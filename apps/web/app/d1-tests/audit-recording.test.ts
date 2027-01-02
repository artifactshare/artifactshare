import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { unstable_splitSqlQuery } from 'wrangler'
import { createD1TestServer, d1TestWorker } from '../test/d1-test-server'
import { requestTimeD1 } from '../test/request-time-d1'

const d1 = requestTimeD1()
const pending = vi.hoisted(() => [] as Promise<unknown>[])
vi.mock('cloudflare:workers', () => ({
  env: {
    DB: d1.binding,
    APP_ENV: 'development',
    DEV_FLAGS: 'business-audit-log',
  },
  waitUntil: (promise: Promise<unknown>) => pending.push(promise),
}))

const { runWithAuditSource } = await import('../lib/audit-source.server')
const { runD1Batch } = await import('../lib/d1-batch.server')
const { recordFileAccess } = await import('../services/audit/access-log.server')
const { createDb } = await import('../services/db.server')
const { listFeedEvents } = await import('../services/events.server')

const ACCESS_ROWS = 50_000
const FEED_ROWS = 600
const viewer = {
  id: 'viewer',
  workspaceId: 'ws',
  email: 'viewer@example.com',
  emailVerified: true,
}

const server = createD1TestServer()
const worker = d1TestWorker(server)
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

async function measure(run: () => Promise<unknown>) {
  rowsRead = 0
  const startedAt = performance.now()
  await run()
  return { rowsRead, ms: Math.round(performance.now() - startedAt) }
}

beforeAll(async () => {
  await server.listen()
  database = (await worker.getEnv()).DB
  const schema = readFileSync(
    new URL('../../db/schema.sql', import.meta.url),
    'utf8',
  )
  await database.batch(
    unstable_splitSqlQuery(schema).map((sql) => database.prepare(sql)),
  )
  const at = '2026-12-01T00:00:00.000Z'
  await database.batch(
    [
      `INSERT INTO workspaces (id, hd, name, created_at) VALUES ('ws', 'example.com', 'Example', '${at}')`,
      `INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id) VALUES
        ('owner', 'owner@example.com', 1, 'Owner', '${at}', '${at}', 'ws'),
        ('viewer', 'viewer@example.com', 1, 'Viewer', '${at}', '${at}', 'ws')`,
      `INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at)
        VALUES ('inbox', 'ws', 'inbox', 'owner', 'owner', 'Inbox', '${at}', '${at}')`,
      `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < 99)
        INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, container_id, created_at, updated_at)
        SELECT 'file' || i, 'ws', 'owner', 'file' || i || '.html', 'html_page', 'workspace', 'inbox', '${at}', '${at}' FROM n`,
      `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${FEED_ROWS - 1})
        INSERT INTO activities (id, workspace_id, type, actor_user_id, shareable_id, created_at)
        SELECT 'feed' || i, 'ws', 'artifact_viewed', 'viewer', 'file' || (i % 100),
          strftime('%Y-%m-%dT%H:%M:%fZ', '2026-12-31', '-' || i || ' hours') FROM n`,
    ].map((sql) => database.prepare(sql)),
  )
  d1.connect(
    new Proxy(database, {
      get(target, key) {
        if (key === 'prepare')
          return (query: string) => counted(target.prepare(query))
        const value = Reflect.get(target, key) as unknown
        return typeof value === 'function' ? value.bind(target) : value
      },
    }),
  )
})
afterAll(() => server.close())

test('a batch names the actor of its changes and forgets them', async () => {
  const db = createDb(database)
  await runWithAuditSource({ via: 'cli', actorUserId: 'owner' }, () =>
    runD1Batch(
      db,
      db.insertInto('shareable_grants').values({
        shareable_id: 'file0',
        granted_email: 'guest@other.example',
        granted_at: '2026-12-02T00:00:00.000Z',
        granted_by: 'owner',
      }),
    ),
  )
  const { results } = await database
    .prepare(
      "SELECT via, actor_email, subject_name, subject_email FROM activities WHERE type = 'share.grant'",
    )
    .all()
  expect(results).toEqual([
    {
      via: 'cli',
      actor_email: 'owner@example.com',
      subject_name: 'file0.html',
      subject_email: 'guest@other.example',
    },
  ])
  const context = await database.prepare('SELECT * FROM audit_context').all()
  expect(context.results).toEqual([])
  await db.destroy()
})
