import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createTestHarness, unstable_splitSqlQuery } from 'wrangler'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'

const bucketObjects = vi.hoisted(() => new Map<string, ArrayBuffer>())

vi.mock('cloudflare:workers', () => ({
  env: {
    get DB() {
      return database
    },
    BUCKET: {
      put: async (key: string, body: ArrayBuffer | ReadableStream) => {
        bucketObjects.set(key, await new Response(body).arrayBuffer())
      },
      get: async (key: string) => {
        const body = bucketObjects.get(key)
        return body
          ? { body: new Response(body).body, size: body.byteLength }
          : null
      },
      delete: async (keys: string | string[]) => {
        for (const key of Array.isArray(keys) ? keys : [keys])
          bucketObjects.delete(key)
      },
      list: async () => ({ objects: [], truncated: false }),
    },
    ['BETTER_AUTH_' + 'SECRET']: 'd1-test-secret-with-enough-entropy',
  },
  waitUntil: () => {},
}))

import { createDb } from '../services/db.server'
import { publishSkill } from '../services/skill/skill-publish.server'
import { sessionUser } from '~/test/auth-fixtures'

const server = createTestHarness({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  workers: [{ configPath: '../sandbox/wrangler.jsonc' }],
})
const worker = server.getWorker<{ DB: D1Database }>()
let database: D1Database

const at = '2026-12-13T00:00:00.000Z'
const FILLER_MEMBERS = 40
const OTHER_SKILLS = 10
const ROWS_READ_ON_MAIN_6F011A5E = { owner: 68, writer: 79 }

beforeAll(async () => {
  await server.listen()
  database = (await worker.getEnv()).DB
  const baseline = '0055_d1_name_cutover_clean_rebuild_v2.sql'
  await database.batch(
    unstable_splitSqlQuery(
      readFileSync(
        new URL(`../../db/baselines/${baseline}`, import.meta.url),
        'utf8',
      ),
    )
      .filter((statement) => !/^\s*PRAGMA/iu.test(statement))
      .map((statement) => database.prepare(statement)),
  )
  for (const name of readdirSync(
    new URL('../../db/migrations/', import.meta.url),
  ).sort()) {
    if (name <= baseline || !name.endsWith('.sql')) continue
    await database.batch(
      unstable_splitSqlQuery(
        readFileSync(
          new URL(`../../db/migrations/${name}`, import.meta.url),
          'utf8',
        ),
      ).map((statement) => database.prepare(statement)),
    )
  }
})

afterAll(async () => {
  await server.close()
})

function measuring(source: D1Database) {
  const counter = { rowsRead: 0 }
  const inner = new WeakMap<object, D1PreparedStatement>()
  const count = <T extends { meta?: { rows_read?: number } }>(result: T) => {
    counter.rowsRead += result.meta?.rows_read ?? 0
    return result
  }
  const observe = (statement: D1PreparedStatement): D1PreparedStatement => {
    const wrapped = new Proxy(statement, {
      get(target, key) {
        if (key === 'bind')
          return (...values: unknown[]) => observe(target.bind(...values))
        if (key === 'all' || key === 'run')
          return async () => count(await target[key]())
        const value = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    inner.set(wrapped, statement)
    return wrapped
  }
  const db = new Proxy(source, {
    get(target, property) {
      if (property === 'prepare')
        return (query: string) => observe(target.prepare(query))
      if (property === 'batch')
        return async (statements: D1PreparedStatement[]) =>
          (
            await target.batch(
              statements.map((statement) => inner.get(statement) ?? statement),
            )
          ).map(count)
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { db, counter }
}

async function seed() {
  const statements = [
    database
      .prepare(
        "INSERT INTO workspaces (id, hd, name, plan, self_upload_enabled, created_at) VALUES ('ws', 'example.com', 'Workspace', 'team', 1, ?)",
      )
      .bind(at),
  ]
  const people = [
    ['admin', 'owner'],
    ['owner', 'member'],
    ['writer', 'member'],
    ...Array.from({ length: FILLER_MEMBERS }, (_, i) => [`m${i}`, 'member']),
  ]
  for (const [id, role] of people)
    statements.push(
      database
        .prepare(
          "INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id, kind) VALUES (?, ?, 1, ?, ?, ?, 'ws', 'human')",
        )
        .bind(id, `${id}@example.com`, id, at, at),
      database
        .prepare(
          "INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at) VALUES ('ws', ?, ?, 'active', ?, ?)",
        )
        .bind(id, role, at, at),
    )
  await database.batch(statements)
}

const skillFolder = (body: string) => [
  new File(
    [`---\nname: report\ndescription: Reports.\n---\n# ${body}\n`],
    'SKILL.md',
  ),
  new File(['# Table\n'], 'references/table.md'),
]

test('one skill publish --to by its owner or a maintainer reads at most twice the D1 rows it read on main', async () => {
  await seed()
  const db = createDb(database)
  const as = (id: string) =>
    sessionUser({
      id,
      email: `${id}@example.com`,
      workspaceId: 'ws',
      hd: 'example.com',
      selfUploadEnabled: true,
    })
  const publish = async (
    target: ReturnType<typeof createDb>,
    who: string,
    skillId: string | null,
    body: string,
  ) => {
    const result = await publishSkill(target, as(who), {
      files: skillFolder(body),
      containerId: null,
      skillId,
      source: skillId === null ? 'folder' : 'to',
    })
    if (result.kind !== 'ok') throw new Error(result.kind)
    return result
  }
  const skill = await publish(db, 'owner', null, 'v1')
  for (let i = 0; i < OTHER_SKILLS; i++) {
    const other = await publishSkill(db, as(`m${i}`), {
      files: [
        new File(
          [`---\nname: other-${i}\ndescription: Other.\n---\n# x\n`],
          'SKILL.md',
        ),
      ],
      containerId: null,
      skillId: null,
      source: 'folder',
    })
    if (other.kind !== 'ok') throw new Error(other.kind)
  }
  await database
    .prepare(
      "UPDATE shareables SET visibility = 'workspace' WHERE artifact_kind = 'skill'",
    )
    .run()
  await database.batch(
    ['writer', ...Array.from({ length: 10 }, (_, i) => `m${i + 20}`)].map(
      (userId) =>
        database
          .prepare(
            'INSERT INTO skill_maintainers (skill_shareable_id, user_id, added_by_user_id, added_at) VALUES (?, ?, ?, ?)',
          )
          .bind(skill.id, userId, 'owner', at),
    ),
  )

  const reads: Record<string, number> = {}
  let version = 1
  for (const who of ['owner', 'writer']) {
    const { db: measuredDatabase, counter } = measuring(database)
    const measured = createDb(measuredDatabase)
    version += 1
    const result = await publish(measured, who, skill.id, `v${version}`)
    expect(result).toMatchObject({ id: skill.id, number: version })
    reads[who] = counter.rowsRead
    await measured.destroy()
  }
  console.info('skill_publish_to_d1_rows_read', JSON.stringify(reads))
  expect(reads.owner).toBeGreaterThan(0)
  expect(reads.owner).toBeLessThanOrEqual(2 * ROWS_READ_ON_MAIN_6F011A5E.owner)
  expect(reads.writer).toBeLessThanOrEqual(
    2 * ROWS_READ_ON_MAIN_6F011A5E.writer,
  )
  await db.destroy()
})
