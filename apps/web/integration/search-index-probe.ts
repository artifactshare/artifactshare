import { workspaceSearchIndex } from '../app/services/search-index/names'
import { searchCliArtifacts } from '../app/services/cli/cli-artifacts.server'
import { createDb } from '../app/services/db.server'
import {
  literalKey,
  groupKey,
  type IndexSearchInput,
} from '../app/services/search-index/query'
import {
  seedSearchBenchmark,
  measureSearchBenchmark,
  measureVisibilitySearch,
  type VisibilityD1Statistics,
} from './search-benchmark-worker'
import {
  normalizeSearchText,
  katakanaRuns,
  INDEX_FORMAT_VERSION,
} from '../app/services/search-index/normalize'
import { WorkspaceSearchIndex as Index } from '../workers/workspace-search-index'

export type SearchProbeDocument = {
  id: string
  title: string
  chunks: Array<{ body: string; script?: string }>
  path?: string
  generation?: string
  active?: boolean
  activityAt?: string
  policy?: {
    owner: string
    container: string
    visibility: 'private' | 'workspace' | 'project' | 'link'
  }
}
type Point = 'registry' | 'idle' | 'put' | 'cleanup'

/** Test-only storage gates: the implementation still runs against real D1, R2 and DO SQL. */
export class WorkspaceSearchIndex extends Index {
  private readonly constructorChanges: number
  private readonly gates: Map<
    Point,
    { reached: boolean; release: () => void; wait: Promise<void> }
  >
  private readonly failures: Map<Point, number>
  private readonly operations: { lists: number; d1: VisibilityD1Statistics }

  constructor(ctx: DurableObjectState, env: Cloudflare.Env) {
    const gates = new Map<
      Point,
      { reached: boolean; release: () => void; wait: Promise<void> }
    >()
    const failures = new Map<Point, number>()
    const operations = {
      lists: 0,
      d1: { statements: 0, rowsRead: 0, rowsWritten: 0 },
    }
    const reach = async (point: Point) => {
      const gate = gates.get(point)
      if (gate) {
        gate.reached = true
        await gate.wait
      }
      const remaining = failures.get(point)
      if (remaining === 0) throw new Error(`injected_${point}_failure`)
      if (remaining !== undefined) failures.set(point, remaining - 1)
    }
    const bucket = new Proxy(env.BUCKET, {
      get(target, property) {
        if (property === 'list')
          return (...args: Parameters<R2Bucket['list']>) => {
            operations.lists++
            return target.list(...args)
          }
        if (property === 'put')
          return async (...args: Parameters<R2Bucket['put']>) => {
            if (String(args[0]).startsWith('search-text/')) await reach('put')
            return target.put(...args)
          }
        if (property === 'delete')
          return async (...args: Parameters<R2Bucket['delete']>) => {
            await reach('cleanup')
            return target.delete(...args)
          }
        const value = Reflect.get(target, property)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const database = new Proxy(env.DB, {
      get(target, property) {
        if (property === 'prepare')
          return (query: string) => {
            const wrap = (
              statement: D1PreparedStatement,
            ): D1PreparedStatement =>
              new Proxy(statement, {
                get(prepared, method) {
                  if (method === 'bind')
                    return (...args: unknown[]) => wrap(prepared.bind(...args))
                  if (method === 'all')
                    return async () => {
                      if (
                        /select "target" from "search_index_rebuilds"/iu.test(
                          query,
                        )
                      )
                        await reach('registry')
                      if (/delete from "search_index_ready"/iu.test(query))
                        await reach('idle')
                      const result = await prepared.all()
                      if (
                        query.includes('AS pending') &&
                        query.includes('search_index_policy_changes')
                      ) {
                        if (
                          !Number.isFinite(result.meta.rows_read) ||
                          !Number.isFinite(result.meta.rows_written)
                        )
                          throw new Error('missing_search_index_d1_measurement')
                        operations.d1.statements++
                        operations.d1.rowsRead += result.meta.rows_read
                        operations.d1.rowsWritten += result.meta.rows_written
                      }
                      return result
                    }
                  const value = Reflect.get(prepared, method)
                  return typeof value === 'function'
                    ? value.bind(prepared)
                    : value
                },
              })
            return wrap(target.prepare(query))
          }
        const value = Reflect.get(target, property)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    const before = ctx.storage.sql
      .exec<{ n: number }>('SELECT total_changes() AS n')
      .one().n
    super(ctx, { ...env, DB: database, BUCKET: bucket })
    this.constructorChanges =
      ctx.storage.sql.exec<{ n: number }>('SELECT total_changes() AS n').one()
        .n - before
    this.gates = gates
    this.failures = failures
    this.operations = operations
  }
  visibilityD1Statistics(): VisibilityD1Statistics {
    return { ...this.operations.d1 }
  }
  /** Run details while counting the full-text statements it executes. */
  detailsSearches(input: IndexSearchInput, ids: string[]) {
    const storage = this.ctx.storage.sql
    const exec = storage.exec.bind(storage)
    let searches = 0
    Object.defineProperty(storage, 'exec', {
      configurable: true,
      value: (...args: Parameters<SqlStorage['exec']>) => {
        if (/\bMATCH\b/.test(args[0])) searches++
        return exec(...args)
      },
    })
    try {
      const rows = this.details(input, ids)
      return { rows, searches }
    } finally {
      Reflect.deleteProperty(storage, 'exec')
    }
  }
  queryState() {
    return {
      constructorChanges: this.constructorChanges,
      changes: this.ctx.storage.sql
        .exec<{ n: number }>('SELECT total_changes() AS n')
        .one().n,
    }
  }
  fixtureCounts() {
    return this.ctx.storage.sql
      .exec<{ indexedFiles: number; policyRows: number }>(
        'SELECT (SELECT count(*) FROM active) AS indexedFiles,(SELECT count(*) FROM file_policy) AS policyRows',
      )
      .one()
  }
  seedDocuments(documents: SearchProbeDocument[]): void {
    this.ensureSchema()
    this.ctx.storage.transactionSync(() => {
      for (const row of documents) {
        const generation = row.generation ?? 'current'
        const document = this.ctx.storage.sql
          .exec<{ id: number }>(
            'INSERT INTO documents(shareable,version,path,generation,owner,container,updated_at,normalized_title,title_key,activity_at,group_key,complete) VALUES(?,?,?,?,?,?,?,?,?,?,?,1) RETURNING id',
            row.id,
            'version',
            row.path ?? 'index.html',
            generation,
            row.policy?.owner ?? 'owner',
            row.policy?.container ?? 'home',
            '2026-09-15T00:00:00.000Z',
            normalizeSearchText(row.title),
            literalKey(row.title),
            row.activityAt ?? '2026-09-15T00:00:00.000Z',
            groupKey(row.title),
          )
          .one().id
        if (row.active !== false)
          this.ctx.storage.sql.exec(
            'INSERT OR REPLACE INTO active(id,generation,fingerprint,content,format) VALUES(?,?,?,?,?)',
            row.id,
            generation,
            'seed',
            'seed',
            INDEX_FORMAT_VERSION,
          )
        if (row.policy) {
          this.ctx.storage.sql.exec(
            'INSERT INTO file_policy(id,owner,container,visibility) VALUES(?,?,?,?) ON CONFLICT(id) DO UPDATE SET owner=excluded.owner,container=excluded.container,visibility=excluded.visibility',
            row.id,
            row.policy.owner,
            row.policy.container,
            row.policy.visibility,
          )
          this.ctx.storage.sql.exec(
            "INSERT INTO container_policy(id,kind,creator) VALUES(?,'inbox',?) ON CONFLICT(id) DO NOTHING",
            row.policy.container,
            row.policy.owner,
          )
          this.ctx.storage.sql.exec(
            'INSERT INTO workspace_policy(singleton,links) VALUES(1,1) ON CONFLICT(singleton) DO NOTHING',
          )
        }
        const columns = [
          [normalizeSearchText(row.title)],
          row.chunks.map((text) => normalizeSearchText(text.body)),
          row.chunks.map((text) => normalizeSearchText(text.script ?? '')),
          row.chunks.map((text) =>
            katakanaRuns([row.title, text.body, text.script ?? ''].join(' ')),
          ),
        ]
        for (const [ordinal, text] of row.chunks.entries()) {
          this.writeChunk(document, ordinal, columns)
          this.ctx.storage.sql.exec(
            'INSERT INTO snippets(document,ordinal,body) VALUES(?,?,?)',
            document,
            ordinal,
            text.body,
          )
        }
      }
    })
  }
  seedSearch(
    workspace: string,
    offset: number,
    count: number,
    size: number,
  ): void {
    this.ensureSchema()
    this.ctx.storage.transactionSync(() => {
      for (let i = offset; i < offset + count; i++) {
        const id = `${workspace}-${i}`
        const key = (size >= 4 && i === size - 2 ? 0 : i)
          .toString(26)
          .replace(/[0-9a-p]/g, (c) =>
            String.fromCharCode(97 + parseInt(c, 26)),
          )
        const title = `alpha ${key}`
        const body = `alpha payload body ${i % 100 === 0 || (size >= 4 && i === size - 2) ? 'rareword partner' : ''}`
        const document = this.ctx.storage.sql
          .exec<{ id: number }>(
            'INSERT INTO documents(shareable,version,path,generation,owner,container,updated_at,normalized_title,title_key,activity_at,group_key,complete) VALUES(?,?,?,?,?,?,?,?,?,?,?,1) RETURNING id',
            id,
            'version',
            'index.html',
            'current',
            `${workspace}-${i === size - 1 ? 'owner' : 'actor'}`,
            `${workspace}-home`,
            '2026-09-15T00:00:00.000Z',
            normalizeSearchText(title),
            title,
            '2026-09-15T00:00:00.000Z',
            groupKey(title),
          )
          .one().id
        this.ctx.storage.sql.exec(
          'INSERT INTO active(id,generation,fingerprint,content,format) VALUES(?,?,?,?,?)',
          id,
          'current',
          'seed',
          'seed',
          INDEX_FORMAT_VERSION,
        )
        const chunk = this.ctx.storage.sql
          .exec<{ id: number }>(
            'INSERT INTO chunks(document,ordinal) VALUES(?,0) RETURNING id',
            document,
          )
          .one().id
        this.ctx.storage.sql.exec(
          'INSERT INTO search(rowid,title,body,script) VALUES(?,?,?,?)',
          chunk,
          normalizeSearchText(title),
          body,
          '',
        )
        this.ctx.storage.sql.exec(
          'INSERT INTO snippets(document,ordinal,body) VALUES(?,0,?)',
          document,
          body,
        )
      }
    })
  }
  listCount(): number {
    return this.operations.lists
  }
  pause(point: Point): void {
    const deferred = Promise.withResolvers<void>()
    this.gates.set(point, {
      reached: false,
      release: deferred.resolve,
      wait: deferred.promise,
    })
  }
  reached(point: Point): boolean {
    return this.gates.get(point)?.reached ?? false
  }
  release(point: Point): void {
    this.gates.get(point)?.release()
    this.gates.delete(point)
  }
  fail(point: Point, after = 0): void {
    this.failures.set(point, after)
  }
  async attemptSync(workspace: string): Promise<{ error: string | null }> {
    try {
      await super.sync(workspace)
      return { error: null }
    } catch (error) {
      return { error: error instanceof Error ? error.message : String(error) }
    }
  }
  /** Create the tables and workspace record a first sync would, for tests that prepare them. */
  createSchema(workspace: string): void {
    this.ensureSchema()
    this.ctx.storage.sql.exec(
      'INSERT OR IGNORE INTO state(singleton,workspace) VALUES(1,?)',
      workspace,
    )
  }
  resume(): Promise<void> {
    return super.alarm()
  }
  async resumeAt(now: number): Promise<void> {
    const original = Date.now
    Date.now = () => now
    try {
      await super.alarm()
    } finally {
      Date.now = original
    }
  }
  nextAlarm(): Promise<number | null> {
    return this.ctx.storage.getAlarm()
  }
}

import app from '../workers/app'

type ProbeEnv = Omit<Cloudflare.Env, 'WORKSPACE_SEARCH_INDEX'> & {
  WORKSPACE_SEARCH_INDEX: DurableObjectNamespace<WorkspaceSearchIndex>
}
// Fetch scopes release RPC references before eviction; the Node binding proxy
// otherwise retains its remote stub until garbage collection.
export default {
  ...app,
  async fetch(request: Request, env: ProbeEnv, ctx: ExecutionContext) {
    if (new URL(request.url).pathname !== '/__test/search-index')
      return app.fetch(request, env, ctx)
    const command = await request.json<{
      workspace: string
      action: string
      point: Point
      after?: number
      now: number
      input: IndexSearchInput
      ids: string[]
      documents: SearchProbeDocument[]
      size: number
      warmup: number
      samples: number
      bypass?: boolean
      offset?: number
      name: string
    }>()
    const stub = workspaceSearchIndex(
      env.WORKSPACE_SEARCH_INDEX,
      command.workspace,
    )
    let result: unknown
    switch (command.action) {
      case 'seedDocuments':
        result = await stub.seedDocuments(command.documents)
        break
      case 'queryState':
        result = await stub.queryState()
        break
      case 'detailsSearches':
        result = await stub.detailsSearches(command.input, command.ids)
        break
      case 'listSearch': {
        const db = createDb(env.DB)
        try {
          result = await searchCliArtifacts(
            db,
            (workspace) =>
              workspaceSearchIndex(env.WORKSPACE_SEARCH_INDEX, workspace),
            { id: 'search-reader' },
            {
              baseUrl: 'https://example.test',
              source: 'cli',
              q: 'bodyneedle',
              authority: {
                kind: 'agent',
                familyId: 'search-family',
                workspaceId: command.workspace,
                projectId: 'search-project',
                projectNameSnapshot: 'Project',
                agentProfileId: 'search-profile',
              },
            },
          )
        } finally {
          await db.destroy()
        }
        break
      }
      case 'search':
        result = await stub.search(command.input)
        break
      case 'groupMembers':
        result = await stub.groupMembers(command.input, command.ids)
        break
      case 'details':
        result = await stub.details(command.input, command.ids)
        break
      case 'seedVisibilitySearch':
        await seedSearchBenchmark(
          env,
          command.workspace,
          command.size,
          true,
          command.offset ?? 0,
        )
        for (
          let offset = command.offset ?? 0;
          offset < command.size;
          offset += 500
        ) {
          const documents = Array.from(
            { length: Math.min(500, command.size - offset) },
            (_, n) => {
              const index = offset + n
              return {
                id: `${command.workspace}-${index}`,
                title: index === 0 ? 'Visible target' : 'visibilityneedle',
                chunks: [{ body: 'visibilityneedle' }],
                policy: {
                  owner: `${command.workspace}-owner`,
                  container: `${command.workspace}-home`,
                  visibility: 'private' as const,
                },
              }
            },
          )
          // Only one bounded write batch may be in flight on this single index.
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          await stub.seedDocuments(documents)
        }
        {
          const db = createDb(env.DB)
          try {
            // This synthetic seed installs complete local policy/content directly.
            // Retire only this workspace's setup feed, outside measured requests.
            await db
              .deleteFrom('search_index_changes')
              .where('workspace_id', '=', command.workspace)
              .execute()
            await db
              .deleteFrom('search_index_policy_changes')
              .where('workspace_id', '=', command.workspace)
              .execute()
            const count = await db
              .selectFrom('shareables')
              .select(db.fn.countAll<number>().as('files'))
              .where('workspace_id', '=', command.workspace)
              .executeTakeFirstOrThrow()
            result = {
              size: command.size,
              fileCount: Number(count.files),
              ...(await stub.fixtureCounts()),
            }
          } finally {
            await db.destroy()
          }
        }
        break
      case 'measureVisibilitySearch':
        result = await measureVisibilitySearch(
          env,
          command.workspace,
          () => stub.visibilityD1Statistics(),
          command.bypass,
        )
        break
      case 'seedSearch':
        await seedSearchBenchmark(env, command.workspace, command.size)
        for (let offset = 0; offset < command.size; offset += 500)
          // Keep one bounded storage batch in flight on this single DO.
          // react-doctor-disable-next-line react-doctor/async-await-in-loop
          await stub.seedSearch(
            command.workspace,
            offset,
            Math.min(500, command.size - offset),
            command.size,
          )
        // The timing fixture also installs its full index directly, outside measurement.
        await env.DB.batch([
          env.DB.prepare(
            'DELETE FROM search_index_changes WHERE workspace_id=?',
          ).bind(command.workspace),
          env.DB.prepare(
            'DELETE FROM search_index_policy_changes WHERE workspace_id=?',
          ).bind(command.workspace),
        ])
        result = { size: command.size }
        break
      case 'measureSearch':
        result = await measureSearchBenchmark(
          env,
          command.workspace,
          command.warmup,
          command.samples,
        )
        break
      case 'sync':
        result = await stub.sync(command.workspace)
        break
      case 'attemptSync':
        result = await stub.attemptSync(command.workspace)
        break
      case 'resume':
        result = await stub.resume()
        break
      case 'syncNamed':
        // Sync an index object by explicit name to exercise its name check.
        result = await env.WORKSPACE_SEARCH_INDEX.getByName(command.name)
          .sync(command.workspace)
          .then(
            () => 'ok',
            (error: unknown) =>
              error instanceof Error ? error.message : String(error),
          )
        break
      case 'resumeNamed':
        // Run the alarm of an index object by explicit name.
        result = await env.WORKSPACE_SEARCH_INDEX.getByName(
          command.name,
        ).resume()
        break
      case 'ensureSchema':
        result = await stub.createSchema(command.workspace)
        break
      case 'resumeAt':
        result = await stub.resumeAt(command.now)
        break
      case 'pause':
        result = await stub.pause(command.point)
        break
      case 'release':
        result = await stub.release(command.point)
        break
      case 'reached':
        result = await stub.reached(command.point)
        break
      case 'fail':
        result = await stub.fail(command.point, command.after)
        break
      case 'listCount':
        result = await stub.listCount()
        break
      case 'nextAlarm':
        result = await stub.nextAlarm()
        break
      default:
        throw new Error('unknown_search_probe_command')
    }
    return Response.json(result ?? null)
  },
}
