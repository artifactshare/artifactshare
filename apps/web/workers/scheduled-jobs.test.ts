import { WRITTEN_ACTIVITY_SQL } from '../app/test/activity-fixtures'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { workerEnv } from '../app/test/typed-fakes/worker-env'
import {
  seedShareable,
  seedWorkspaceMember,
  startWorkerDatabase,
} from '../app/test/worker-runtime'

vi.mock('cloudflare:workers', async () =>
  (await import('../app/test/worker-runtime')).workerRuntimeModule(),
)

const { runScheduled, scheduledJobForCron } = await import('./scheduled-jobs')

const SCHEDULED_AT = Date.parse('2026-09-06T00:00:00.000Z')
const FREQUENT_CRON = '*/5 * * * *'
const DAILY_CRON = '0 17 * * *'

let sqlite: DatabaseSync

// Everything reconciliation reaches in R2 is a list, and the bucket is empty:
// the suite is about which jobs the cron dispatch runs, not object sweeping.
function emptyBucket() {
  const bucket = workerEnv().BUCKET
  return {
    ...bucket,
    list: () =>
      Promise.resolve({
        objects: [],
        truncated: false as const,
        delimitedPrefixes: [],
      }),
  } as R2Bucket
}

function scheduledEnv(overrides: Parameters<typeof workerEnv>[0] = {}) {
  return workerEnv({ BUCKET: emptyBucket(), ...overrides })
}

function searchIndexNamespace(sync: () => Promise<void>) {
  return {
    getByName: () => ({ sync }),
  } as unknown as NonNullable<
    ReturnType<typeof workerEnv>['WORKSPACE_SEARCH_INDEX']
  >
}

function run(sql: string, ...params: Array<string | number | null>) {
  sqlite.prepare(sql).run(...params)
}

function rows<T>(sql: string): T[] {
  return sqlite.prepare(sql).all() as T[]
}

function seedPrunableEvent() {
  run(
    `INSERT INTO activities (id, workspace_id, type, shareable_id, created_at)
     VALUES ('old-view', 'ws1', 'artifact_viewed', 'abc123def4', '2026-01-01T00:00:00.000Z')`,
  )
}

function seedExpiredAnonymousView() {
  run(
    `INSERT INTO anonymous_view_signals (id, shareable_id, workspace_id, viewed_at)
     VALUES ('old-signal', 'abc123def4', 'ws1', '2026-01-01T00:00:00.000Z')`,
  )
}

function seedExpiredLinkPublication() {
  run(
    `INSERT INTO link_publications (workspace_id, shareable_id, latest_published_at)
     VALUES ('ws1', 'abc123def4', '2026-01-01T00:00:00.000Z')`,
  )
}

function seedRevokedRotationReplay() {
  run(
    `INSERT INTO cli_refresh_credentials
       (id, user_id, token_hash, expires_at, revoked_at, created_at,
        rotation_request_hash, rotation_retry_until)
     VALUES ('cred1', 'u1', 'hash1', '2099-01-01T00:00:00.000Z',
       '2026-02-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
       'replay-hash', '2026-02-01T00:00:00.000Z')`,
  )
}

function seedCreateRequests() {
  for (const [id, expiresAt] of [
    ['spent', '2026-09-05T00:00:00.000Z'],
    ['live', '2026-09-07T00:00:00.000Z'],
  ] as const)
    run(
      `INSERT INTO create_requests
         (id, user_id, kind, key_hash, resource_id, created_at, expires_at)
       VALUES (?, 'u1', 'token', ?, 'token1', '2026-09-04T00:00:00.000Z', ?)`,
      id,
      id.padEnd(64, '0'),
      expiresAt,
    )
}

function seedExpiredOutboxEntry() {
  run(
    `INSERT INTO artifact_containers
       (id, workspace_id, kind, name, base_visibility, created_at, updated_at)
     VALUES ('p1', 'ws1', 'project', 'Project', 'workspace',
       '2026-05-26T00:00:00.000Z', '2026-05-26T00:00:00.000Z')`,
  )
  run(
    `INSERT INTO slack_notification_outbox (id, container_id, shareable_id, created_at)
     VALUES ('outbox1', 'p1', 'abc123def4', '2026-01-01T00:00:00.000Z')`,
  )
}

// The deception sweep ages signals against the wall clock, not the cron's
// scheduled time, so a fresh signal has to carry the current timestamp.
function seedPendingDeceptionSignal() {
  const at = new Date().toISOString()
  run(
    `INSERT INTO security_deception_signals
       (id, decoy_id, reason, actor_kind, actor_id, workspace_id, auth_route,
        first_detected_at, day_bucket, hour_bucket, next_attempt_at)
     VALUES ('signal1', 'credential_inventory_v1', 'authenticated_decoy_probe',
       'human', 'u1', 'ws1', 'cookie', ?, ?, ?, ?)`,
    at,
    at.slice(0, 10),
    at.slice(0, 13),
    at,
  )
}

beforeEach(() => {
  sqlite = startWorkerDatabase()
  seedWorkspaceMember(sqlite, { workspaceId: 'ws1', userId: 'u1' })
  seedShareable(sqlite, {
    shareableId: 'abc123def4',
    workspaceId: 'ws1',
    ownerUserId: 'u1',
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  sqlite.close()
})

describe('scheduledJobForCron', () => {
  test('scheduledJobForCron は表にある cron だけを振り分ける', () => {
    expect(scheduledJobForCron(FREQUENT_CRON)).toBe('slack-notifications')
    expect(scheduledJobForCron(DAILY_CRON)).toBe('reconciliation')
    // 表にない cron を reconciliation とみなすと、reconciliation の cron を
    // 書き換えてもこのテストが通ってしまう。
    expect(scheduledJobForCron('0 18 * * *')).toBeNull()
    expect(scheduledJobForCron('*/10 * * * *')).toBeNull()
    expect(scheduledJobForCron('')).toBeNull()
    // Object の prototype のキーも cron ではない。
    expect(scheduledJobForCron('toString')).toBeNull()
    expect(scheduledJobForCron('constructor')).toBeNull()
  })

  test('本番設定の cron が両 job を 1 つずつ覆う', async () => {
    // 設定と振り分けの契約: 本番デプロイが読む cloudflare.config.ts の本番の
    // cron 式が変わったときに、Slack 通知が止まったり日次リコンサイルが
    // 5 分間隔で走ったりする事故をテストで検知する。公開用の設定は
    // ローカルとプレビューの設定で、日次リコンサイルを持たない。
    const { default: define } = await import('../cloudflare.config')
    const { worker } = define({ mode: 'production' } as Parameters<
      typeof define
    >[0])
    const crons = worker.triggers.flatMap((trigger) =>
      trigger.type === 'scheduled' ? [trigger.schedule] : [],
    )
    expect(crons.length).toBeGreaterThan(0)
    const jobs = crons.map((cron) => scheduledJobForCron(cron!))
    expect(jobs.filter((j) => j === 'slack-notifications')).toHaveLength(1)
    expect(jobs.filter((j) => j === 'reconciliation')).toHaveLength(1)
    // 本番の cron に、どの job にも対応しないものがない。
    expect(jobs.filter((j) => j === null)).toHaveLength(0)
  })
})

describe('every-cron cleanups', () => {
  test.each([FREQUENT_CRON, DAILY_CRON])(
    'the %s cron clears revoked rotation replays, stale link publications and spent create keys',
    async (cron) => {
      seedRevokedRotationReplay()
      seedExpiredLinkPublication()
      seedCreateRequests()

      await runScheduled(cron, scheduledEnv(), SCHEDULED_AT)

      expect(
        rows('SELECT rotation_request_hash FROM cli_refresh_credentials'),
      ).toEqual([{ rotation_request_hash: null }])
      expect(rows('SELECT * FROM link_publications')).toEqual([])
      expect(rows('SELECT id FROM create_requests')).toEqual([{ id: 'live' }])
    },
  )

  test.each([
    [
      'cli_refresh_credentials',
      'cli_rotation_replay_cleanup_failed',
      'SELECT * FROM link_publications',
    ],
    [
      'link_publications',
      'link_publication_cleanup_failed',
      'SELECT rotation_request_hash FROM cli_refresh_credentials WHERE rotation_request_hash IS NOT NULL',
    ],
    [
      'create_requests',
      'create_request_cleanup_failed',
      'SELECT * FROM link_publications',
    ],
  ])(
    'a failing %s cleanup is reported without its message and lets the rest of the cron run',
    async (table, operation, survivingWork) => {
      seedRevokedRotationReplay()
      seedExpiredLinkPublication()
      seedExpiredOutboxEntry()
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.spyOn(console, 'log').mockImplementation(() => {})
      sqlite.exec(`DROP TABLE ${table}`)

      await runScheduled(FREQUENT_CRON, scheduledEnv(), SCHEDULED_AT)

      expect(error).toHaveBeenCalledWith(
        expect.objectContaining({ operation, cause: 'Error' }),
      )
      expect(JSON.stringify(error.mock.calls)).not.toContain(table)
      expect(rows(survivingWork)).toEqual([])
      expect(rows('SELECT * FROM slack_notification_outbox')).toEqual([])
    },
  )
})

describe('daily reconciliation cron', () => {
  test('prunes anonymous view signals and retained events only in the daily branch', async () => {
    seedPrunableEvent()
    seedExpiredAnonymousView()
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await runScheduled(FREQUENT_CRON, scheduledEnv(), SCHEDULED_AT)

    expect(rows('SELECT id FROM anonymous_view_signals')).toEqual([
      { id: 'old-signal' },
    ])
    expect(
      rows(`SELECT id FROM activities WHERE ${WRITTEN_ACTIVITY_SQL}`),
    ).toEqual([{ id: 'old-view' }])

    await runScheduled(DAILY_CRON, scheduledEnv(), SCHEDULED_AT)

    expect(rows('SELECT * FROM anonymous_view_signals')).toEqual([])
    expect(
      rows(`SELECT * FROM activities WHERE ${WRITTEN_ACTIVITY_SQL}`),
    ).toEqual([])
  })

  test('the daily cron deletes every sandbox token use a day past its expiry and keeps the rest', async () => {
    run(
      `INSERT INTO sandbox_token_uses (jti, expires_at)
       WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2500)
       SELECT 'old-' || i, ? FROM n`,
      new Date(SCHEDULED_AT - 86_400_000).toISOString(),
    )
    run(
      'INSERT INTO sandbox_token_uses (jti, expires_at) VALUES (?, ?), (?, ?)',
      'just-expired',
      new Date(SCHEDULED_AT - 1000).toISOString(),
      'live',
      new Date(SCHEDULED_AT + 1000).toISOString(),
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await runScheduled(DAILY_CRON, scheduledEnv(), SCHEDULED_AT)

    expect(rows('SELECT jti FROM sandbox_token_uses ORDER BY jti')).toEqual([
      { jti: 'just-expired' },
      { jti: 'live' },
    ])
  })

  test('deletes expired sign-in events only in the daily branch', async () => {
    run(
      `INSERT INTO sign_in_events (id, kind, method, reason, created_at)
       VALUES ('old', 'sign_in_failed', 'email', 'INVALID_OTP', '2020-01-01T00:00:00.000Z')`,
    )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await runScheduled(FREQUENT_CRON, scheduledEnv(), SCHEDULED_AT)
    expect(rows('SELECT id FROM sign_in_events')).toEqual([{ id: 'old' }])

    await runScheduled(DAILY_CRON, scheduledEnv(), SCHEDULED_AT)
    expect(rows('SELECT id FROM sign_in_events')).toEqual([])
  })

  test('purges early access notes 180 days after the decision only in the daily branch', async () => {
    for (const [id, decidedAt] of [
      ['old', '2026-03-01T00:00:00.000Z'],
      ['recent', '2026-08-01T00:00:00.000Z'],
    ] as const)
      run(
        `INSERT INTO skill_early_access_requests
           (id, workspace_id, requested_by_user_id, use_cases, ai_tools, note, status, decided_at, created_at, updated_at)
         VALUES (?, 'ws1', 'u1', '["other"]', '["other"]', 'note', 'withdrawn', ?, ?, ?)`,
        id,
        decidedAt,
        decidedAt,
        decidedAt,
      )
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await runScheduled(FREQUENT_CRON, scheduledEnv(), SCHEDULED_AT)
    expect(
      rows('SELECT id, note FROM skill_early_access_requests ORDER BY id'),
    ).toEqual([
      { id: 'old', note: 'note' },
      { id: 'recent', note: 'note' },
    ])

    await runScheduled(DAILY_CRON, scheduledEnv(), SCHEDULED_AT)
    expect(
      rows('SELECT id, note FROM skill_early_access_requests ORDER BY id'),
    ).toEqual([
      { id: 'old', note: null },
      { id: 'recent', note: 'note' },
    ])
  })

  test('reviews the bot inventory and mails admins only in the daily branch', async () => {
    run("UPDATE workspace_members SET role = 'owner' WHERE user_id = 'u1'")
    run(
      `INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id, kind)
       VALUES ('bot1', 'bot1@bots.artifactshare.invalid', 1, 'Idle bot',
         '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'ws1', 'bot')`,
    )
    const send = vi.fn(async (_message: unknown) => {})
    const env = scheduledEnv({ EMAIL: { send } as unknown as SendEmail })
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await runScheduled(FREQUENT_CRON, env, SCHEDULED_AT)
    expect(send).not.toHaveBeenCalled()

    await runScheduled(DAILY_CRON, env, SCHEDULED_AT)
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'u1@example.com',
        subject: expect.stringContaining('Idle bot'),
      }),
    )
    expect(
      rows(
        'SELECT bot_user_id FROM bot_inventory WHERE unused_notice_at IS NOT NULL',
      ),
    ).toEqual([{ bot_user_id: 'bot1' }])
  })

  test('warns the owner of an unused API token only in the daily branch', async () => {
    run(
      `INSERT INTO api_tokens (id, user_id, name, token_hash, created_at)
       VALUES ('t1', 'u1', 'Idle token', 'hash-t1', '2026-01-01T00:00:00.000Z')`,
    )
    const send = vi.fn(async (_message: unknown) => {})
    const env = scheduledEnv({ EMAIL: { send } as unknown as SendEmail })
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await runScheduled(FREQUENT_CRON, env, SCHEDULED_AT)
    expect(send).not.toHaveBeenCalled()

    await runScheduled(DAILY_CRON, env, SCHEDULED_AT)
    expect(send).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'u1@example.com',
        subject: expect.stringContaining('Idle token'),
      }),
    )
  })

  test('keeps the signal cleanup it ran before a failing reconciliation', async () => {
    seedExpiredAnonymousView()
    vi.spyOn(console, 'log').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    sqlite.exec('DROP TABLE activities')

    await expect(
      runScheduled(DAILY_CRON, scheduledEnv(), SCHEDULED_AT),
    ).rejects.toThrow('reconciliation failed')
    expect(rows('SELECT * FROM anonymous_view_signals')).toEqual([])
  })

  test('names a cron no job claims and reconciles anyway', async () => {
    seedPrunableEvent()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    seedExpiredOutboxEntry()

    await runScheduled('7 3 * * 1', scheduledEnv(), SCHEDULED_AT)

    expect(error).toHaveBeenCalledWith('scheduled_cron_unmapped', {
      cron: '7 3 * * 1',
    })
    expect(
      rows(`SELECT * FROM activities WHERE ${WRITTEN_ACTIVITY_SQL}`),
    ).toEqual([])
    // The frequent branch did not run in its place.
    expect(rows('SELECT id FROM slack_notification_outbox')).toEqual([
      { id: 'outbox1' },
    ])
  })
})

describe('frequent cron jobs', () => {
  test('dispatches search, drains the outbox, and sweeps deception signals', async () => {
    seedExpiredOutboxEntry()
    const synced: string[] = []
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await runScheduled(
      FREQUENT_CRON,
      scheduledEnv({
        WORKSPACE_SEARCH_INDEX: searchIndexNamespace(async () => {
          synced.push('ws1')
        }),
      }),
      SCHEDULED_AT,
    )

    expect(synced).toEqual(['ws1'])
    expect(
      rows<{ dispatched_at: string }>(
        'SELECT dispatched_at FROM search_index_ready',
      )[0]?.dispatched_at,
    ).not.toBe('')
    expect(rows('SELECT * FROM slack_notification_outbox')).toEqual([])
  })

  test.each(['search', 'outbox', 'deception'] as const)(
    'starts every frequent job when %s fails',
    async (failing) => {
      seedExpiredOutboxEntry()
      seedPendingDeceptionSignal()
      const synced: string[] = []
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      vi.spyOn(console, 'log').mockImplementation(() => {})
      if (failing === 'outbox') sqlite.exec('DROP TABLE slack_notify_nonces')
      const webhook =
        failing === 'deception' ? undefined : 'https://hooks.example.test/ok'
      vi.stubGlobal(
        'fetch',
        vi.fn(() => Promise.resolve(new Response('ok'))),
      )

      const scheduled = runScheduled(
        FREQUENT_CRON,
        scheduledEnv({
          SLACK_ALERT_WEBHOOK_URL: webhook,
          WORKSPACE_SEARCH_INDEX: searchIndexNamespace(async () => {
            synced.push('ws1')
            if (failing === 'search') throw new Error('index unavailable')
          }),
        }),
        SCHEDULED_AT,
      )

      await expect(scheduled).rejects.toThrow()
      expect(synced).toEqual(['ws1'])
      expect(
        rows<{ status: string; failure_code: string | null }>(
          'SELECT status, failure_code FROM security_deception_signals',
        ),
      ).toEqual([
        failing === 'deception'
          ? { status: 'retry', failure_code: 'configuration_missing' }
          : { status: 'delivered', failure_code: null },
      ])
      if (failing === 'outbox') {
        expect(() =>
          rows('SELECT * FROM slack_notification_outbox'),
        ).not.toThrow()
      } else {
        expect(rows('SELECT * FROM slack_notification_outbox')).toEqual([])
      }
      expect(JSON.stringify(error.mock.calls)).not.toContain(
        'index unavailable',
      )
    },
  )

  test('reports the deception sweep failure under its own marker', async () => {
    seedPendingDeceptionSignal()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})

    await expect(
      runScheduled(FREQUENT_CRON, scheduledEnv(), SCHEDULED_AT),
    ).rejects.toThrow('security_deception_scheduled_failed')
    expect(error).toHaveBeenCalledWith('security_deception_scheduled_failed')
  })
})
