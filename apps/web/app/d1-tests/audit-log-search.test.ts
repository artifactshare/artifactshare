import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { unstable_splitSqlQuery } from 'wrangler'
import type { AuditLogFilters } from '../lib/audit-log'
import { createD1TestServer, d1TestWorker } from '../test/d1-test-server'

vi.mock('cloudflare:workers', () => ({
  env: {
    WORKSPACE_ACCESS_LOG: {
      getByName: () => ({
        plan: async () => ({ open: [], segments: [] }),
      }),
    },
  },
  waitUntil: () => {},
}))

const { createDb } = await import('../services/db.server')
const { openAuditLog } = await import('../services/audit/audit-log.server')

const CHANGES = 20_000
const PAGE = 50
const FILES = 2_000
const NO_FILTERS: AuditLogFilters = {
  from: '',
  to: '',
  person: '',
  file: '',
  action: '',
}

const server = createD1TestServer()
let database: D1Database
let rowsRead = 0

function counted(statement: D1PreparedStatement): D1PreparedStatement {
  return new Proxy(statement, {
    get(target, key) {
      if (key === 'bind')
        return (...values: unknown[]) => counted(target.bind(...values))
      if (key === 'all' || key === 'run')
        return async () => {
          const result = await target[key]()
          rowsRead += result.meta.rows_read
          return result
        }
      const value = Reflect.get(target, key) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
}

beforeAll(async () => {
  await server.listen()
  database = (await d1TestWorker(server).getEnv()).DB
  const schema = readFileSync(
    new URL('../../db/schema.sql', import.meta.url),
    'utf8',
  )
  await database.batch(
    unstable_splitSqlQuery(schema).map((sql) => database.prepare(sql)),
  )
  const at = '2026-01-01T00:00:00.000Z'
  const time = (minutes: string) =>
    `strftime('%Y-%m-%dT%H:%M:%fZ', '2026-12-31', '-' || (${minutes}) || ' minutes')`
  const numbers = (count: number) =>
    `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${count - 1})`
  for (const sql of [
    `INSERT INTO workspaces (id, hd, name, created_at) VALUES ('ws', 'example.com', 'Example', '${at}')`,
    `${numbers(100)} INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id)
      SELECT 'u' || i, 'u' || i || '@example.com', 1, 'User ' || i, '${at}', '${at}', 'ws' FROM n`,
    `INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at)
      VALUES ('inbox', 'ws', 'inbox', 'u1', 'u1', 'Inbox', '${at}', '${at}')`,
    `${numbers(FILES)} INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, container_id, created_at, updated_at)
      SELECT 'file' || i, 'ws', 'u1', 'Report ' || i || '.html', 'html_page', 'workspace', 'inbox', '${at}', '${at}' FROM n`,
    `${numbers(CHANGES)} INSERT INTO activities
      (id, workspace_id, type, actor_user_id, actor_email, via, subject_type, subject_id, subject_name, created_at)
      SELECT 'move' || i, 'ws', 'artifact.move', 'u' || (i % 100), 'u' || (i % 100) || '@example.com', 'web',
        'shareable', 'file' || (i % ${FILES}), 'Report', ${time('i * 2')} FROM n`,
    `${numbers(CHANGES)} INSERT INTO activities (id, workspace_id, type, actor_user_id, shareable_id, created_at)
      SELECT 'feed' || i, 'ws', 'artifact_viewed', 'u1', 'file1', ${time('i')} FROM n`,
    `INSERT INTO activities (id, workspace_id, type, actor_user_id, subject_type, subject_id, subject_email, created_at)
      VALUES ('grant', 'ws', 'share.grant', 'u1', 'shareable', 'file7', 'guest@other.example', '2026-01-05T00:00:00.000Z')`,
    `INSERT INTO activities (id, workspace_id, type, actor_user_id, shareable_id, subject_id, created_at)
      VALUES ('created', 'ws', 'artifact_created', 'u1', 'file7', 'v1', '2026-01-04T00:00:00.000Z')`,
  ])
    await database.prepare(sql).run()
}, 120_000)
afterAll(() => server.close())

test('each way to search a busy workspace reads about what it shows', async () => {
  const measured = new Proxy(database, {
    get(target, key) {
      if (key === 'prepare')
        return (query: string) => counted(target.prepare(query))
      const value = Reflect.get(target, key) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const db = createDb(measured)
  const search = async (
    filters: Partial<AuditLogFilters>,
    before: string | null = null,
  ) => {
    rowsRead = 0
    const page = await (
      await openAuditLog(db, {
        workspaceId: 'ws',
        filters: { ...NO_FILTERS, ...filters },
        timeZone: 'Asia/Tokyo',
      })
    )({ before, limit: PAGE })
    return {
      ids: page.entries.map(({ id }) => id),
      before: page.before,
      rowsRead,
    }
  }
  const aFew = 5 * PAGE
  const newest = await search({})
  const older = await search({}, newest.before)
  const sameFile = await search({ file: 'https://example.test/a/file7' })
  const onePage = {
    newest,
    older,
    day: await search({ from: '2026-12-30', to: '2026-12-30' }),
    person: await search({ person: 'u3@example.com' }),
    files: await search({ action: 'files' }),
  }
  for (const [name, page] of Object.entries(onePage)) {
    expect(page.ids, name).toHaveLength(PAGE)
    expect(page.rowsRead, name).toBeLessThanOrEqual(aFew)
  }
  expect(older.ids[0]).toBe(`move${PAGE}`)
  expect(sameFile.ids).toEqual([
    ...Array.from({ length: 10 }, (_, i) => `move${7 + i * FILES}`),
    'grant',
    'created',
  ])
  expect(sameFile.rowsRead).toBeLessThanOrEqual(aFew)
  const named = await search({ file: 'report 1999' })
  expect(named.ids).toHaveLength(10)
  expect(named.rowsRead).toBeLessThanOrEqual(2 * FILES + CHANGES + aFew)
  expect((await search({ person: 'guest@other.example' })).ids).toEqual([
    'grant',
  ])
  expect((await search({ action: 'sharing' })).ids).toEqual(['grant'])
  await db.destroy()
})
