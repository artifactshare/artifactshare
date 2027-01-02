import { DatabaseSync } from 'node:sqlite'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { fileAccessReader } from '../app/services/audit/access-log-search'
import type { FileAccess } from '../app/services/audit/access-log-store'
import { d1OnSqlite } from '../app/test/d1-on-sqlite'
import { r2OnMemory } from '../app/test/r2-on-memory'
import { createMigratedInMemoryDb } from '../app/test/sqlite-fixture'

const runtime = vi.hoisted(() => ({ env: {} as Record<string, unknown> }))
vi.mock('cloudflare:workers', () => ({
  env: runtime.env,
  DurableObject: class {
    constructor(
      protected ctx: DurableObjectState,
      protected env: Cloudflare.Env,
    ) {}
  },
}))

const { WorkspaceAccessLog } = await import('./workspace-access-log')

const DAY = 86_400_000
const START = Date.parse('2026-12-15T12:00:00.000Z')
const ACCESS: FileAccess = {
  type: 'artifact.view',
  at: START,
  file: { id: 'file1', name: 'Plan' },
  actor: null,
  via: 'web',
  clientName: null,
}

let sqlite: DatabaseSync
let bucket: R2Bucket
let log: InstanceType<typeof WorkspaceAccessLog>
let alarm: number | null

beforeEach(() => {
  vi.useFakeTimers({ now: START, toFake: ['Date'] })
  ;({ sqlite } = createMigratedInMemoryDb())
  const createdAt = '2026-12-01T00:00:00.000Z'
  sqlite.exec(`
    INSERT INTO workspaces (id, name, created_at) VALUES ('ws', 'Example', '${createdAt}'), ('ws2', 'Other', '${createdAt}');
    INSERT INTO activities (id, workspace_id, type, subject_type, subject_id, created_at) VALUES
      ('grant', 'ws', 'share.grant', 'shareable', 'file1', '2025-01-01T00:00:00.000Z'),
      ('old-sign-in', 'ws', 'auth.sign_in', 'user', 'u1', '2025-11-01T00:00:00.000Z'),
      ('sign-in', 'ws', 'auth.sign_in', 'user', 'u1', '${createdAt}'),
      ('export', 'ws', 'audit_log.export', 'workspace', 'ws', '${createdAt}'),
      ('elsewhere', 'ws2', 'auth.sign_in', 'user', 'u2', '${createdAt}');
  `)
  bucket = r2OnMemory()
  Object.assign(runtime.env, {
    APP_ENV: 'development',
    DEV_FLAGS: 'business-audit-log',
    DB: d1OnSqlite(sqlite),
    BUCKET: bucket,
  })
  let database = new DatabaseSync(':memory:')
  const kv = new Map<string, unknown>()
  alarm = null
  const storage = {
    sql: {
      exec: (query: string, ...values: never[]) => ({
        toArray: () => database.prepare(query).all(...values),
      }),
    },
    transactionSync: (work: () => void) => work(),
    kv: {
      get: (key: string) => kv.get(key),
      put: (key: string, value: unknown) => void kv.set(key, value),
      delete: (key: string) => kv.delete(key),
    },
    getAlarm: () => Promise.resolve(alarm),
    setAlarm: (at: number) => Promise.resolve(void (alarm = at)),
    deleteAlarm: () => Promise.resolve(void (alarm = null)),
    deleteAll: () => {
      database = new DatabaseSync(':memory:')
      kv.clear()
      return Promise.resolve()
    },
  }
  log = new WorkspaceAccessLog(
    { storage } as unknown as DurableObjectState,
    runtime.env as unknown as Cloudflare.Env,
  )
})

async function runAlarmsFor(days: number) {
  const end = Date.now() + days * DAY
  while (alarm !== null && alarm <= end) {
    vi.setSystemTime(alarm)
    await log.alarm()
  }
  vi.setSystemTime(end)
}

const views = async () =>
  (
    await fileAccessReader(
      { plan: (search) => Promise.resolve(log.plan(search)) },
      bucket,
      { from: null, until: null, person: '', file: null, type: null },
    )({ before: null, limit: 50 })
  ).length

const files = async () => (await bucket.list()).objects.map(({ key }) => key)

const history = () =>
  sqlite
    .prepare('SELECT id FROM activities ORDER BY id')
    .all()
    .map(({ id }) => id)

test('a past month moves to a file within a day, and stays for a year', async () => {
  await log.record('ws', ACCESS)
  await runAlarmsFor(16)
  expect(await files()).toEqual([])
  await runAlarmsFor(2)
  expect(await files()).toEqual([`access-log/ws/2026-12/${START}-1.parquet`])
  expect(await views()).toBe(1)
  await runAlarmsFor(364)
  expect(await views()).toBe(1)
  await runAlarmsFor(6)
  expect([await views(), await files()]).toEqual([0, []])
})

test('sign-ins leave after 400 days and changes never do', async () => {
  await log.watch('ws')
  await runAlarmsFor(1)
  expect(history()).toEqual(['elsewhere', 'export', 'grant', 'sign-in'])
})

describe('when the contract ends', () => {
  beforeEach(async () => {
    await bucket.put('access-log/ws/2026-11/left-behind.parquet', 'x')
    await bucket.put('access-log/ws2/2026-11/other.parquet', 'x')
    await log.record('ws', ACCESS)
    await runAlarmsFor(20)
    runtime.env.DEV_FLAGS = ''
  })

  test('everything but the changes is gone 30 days later', async () => {
    await runAlarmsFor(30)
    expect(await views()).toBe(1)
    await runAlarmsFor(2)
    expect(await files()).toEqual(['access-log/ws2/2026-11/other.parquet'])
    expect(await views()).toBe(0)
    expect(history()).toEqual(['elsewhere', 'grant'])
    expect(alarm).toBeNull()

    runtime.env.DEV_FLAGS = 'business-audit-log'
    await log.record('ws', { ...ACCESS, at: Date.now() })
    expect(await views()).toBe(1)
    expect(alarm).toBe(Date.now() + DAY)
  })

  test.each(['FLAGS', 'DB'])(
    'an unanswered %s lookup on the last day deletes nothing',
    async (binding) => {
      await runAlarmsFor(30)
      const failing =
        binding === 'FLAGS'
          ? {
              getBooleanDetails: () =>
                Promise.resolve({ value: false, errorCode: 'GENERAL' }),
            }
          : { prepare: () => ({ bind: () => ({}) }) }
      const working = runtime.env[binding]
      runtime.env[binding] = failing
      vi.setSystemTime(alarm!)
      await expect(log.alarm()).rejects.toThrow()
      runtime.env[binding] = working
      expect(await views()).toBe(1)
      expect(history()).toContain('sign-in')
    },
  )

  test('coming back in time keeps the log and starts the count again', async () => {
    await runAlarmsFor(29)
    runtime.env.DEV_FLAGS = 'business-audit-log'
    await runAlarmsFor(2)
    runtime.env.DEV_FLAGS = ''
    await runAlarmsFor(29)
    expect(await views()).toBe(1)
  })

  test('a deleted workspace is purged the next day', async () => {
    sqlite.exec(
      "PRAGMA foreign_keys = OFF; DELETE FROM workspaces WHERE id = 'ws'",
    )
    await runAlarmsFor(1)
    expect(await views()).toBe(0)
  })
})
