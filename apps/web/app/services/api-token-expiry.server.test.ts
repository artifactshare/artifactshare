import type { DatabaseSync } from 'node:sqlite'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { seedUser, seedWorkspace } from '~/test/db-seed-fixture'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'
import { expireUnusedApiTokens } from './api-token-expiry.server'
import { listApiTokens } from './api-tokens.server'

const DAY_MS = 24 * 60 * 60 * 1000
const CREATED = new Date('2026-01-01T17:00:00.000Z')

type Sent = { to: string; subject: string; text: string }

let sqlite: DatabaseSync
let db: Kysely<DB>
let sent: Sent[]

function day(days: number) {
  return new Date(CREATED.getTime() + days * DAY_MS)
}

function seedToken(id: string, options: { usedOn?: number } = {}) {
  sqlite
    .prepare(
      `INSERT INTO api_tokens (id, user_id, name, token_hash, created_at, last_used_at)
       VALUES (?, 'u1', ?, ?, ?, ?)`,
    )
    .run(
      id,
      `Token ${id}`,
      `hash-${id}`,
      CREATED.toISOString(),
      options.usedOn === undefined ? null : day(options.usedOn).toISOString(),
    )
}

function useToken(id: string, onDay: number) {
  sqlite
    .prepare('UPDATE api_tokens SET last_used_at = ? WHERE id = ?')
    .run(day(onDay).toISOString(), id)
}

function run(onDay: number, sendEmail?: (message: Sent) => Promise<void>) {
  return expireUnusedApiTokens(db, {
    now: day(onDay),
    origin: 'https://artifactshare.com',
    sendEmail:
      sendEmail ??
      (async (message) => {
        sent.push(message)
      }),
  })
}

function token(id: string) {
  return sqlite
    .prepare(
      `SELECT unused_notice_at AS noticeAt, revoked_at AS revokedAt
       FROM api_tokens WHERE id = ?`,
    )
    .get(id) as { noticeAt: string | null; revokedAt: string | null }
}

beforeEach(() => {
  const fixture = createMigratedInMemoryDb()
  sqlite = fixture.sqlite
  db = fixture.db
  sent = []
  seedWorkspace(sqlite)
  seedUser(sqlite, 'u1')
})

afterEach(async () => {
  vi.restoreAllMocks()
  await db.destroy()
})

describe('expireUnusedApiTokens', () => {
  test('mails the owner once after 60 unused days and shows the expiry date', async () => {
    seedToken('idle')
    seedToken('busy', { usedOn: 30 })

    await run(59)
    expect(sent).toEqual([])

    await run(60)
    await run(61)

    expect(sent).toEqual([
      {
        to: 'u1@example.com',
        subject: expect.stringContaining('Token idle'),
        text: expect.stringContaining('2026-04-01'),
      },
    ])
    const listed = await listApiTokens(db, 'u1')
    expect(new Map(listed.map((item) => [item.id, item.expiresAt]))).toEqual(
      new Map([
        ['idle', day(90).toISOString()],
        ['busy', null],
      ]),
    )
  })

  test('revokes a token on day 90 when it stayed unused after the notice', async () => {
    seedToken('idle')
    await run(60)

    await run(89)
    expect(token('idle').revokedAt).toBeNull()

    await run(90)
    expect(token('idle').revokedAt).toBe(day(90).toISOString())
    expect(sent).toHaveLength(2)
    expect(sent[1]).toMatchObject({
      to: 'u1@example.com',
      subject: expect.stringContaining('expired'),
    })
  })

  test('gives a token that is already long unused the full notice period', async () => {
    seedToken('old')
    await run(200)
    expect(token('old').revokedAt).toBeNull()

    await run(229)
    expect(token('old').revokedAt).toBeNull()

    await run(230)
    expect(token('old').revokedAt).toBe(day(230).toISOString())
  })

  test('keeps a token used after the notice and notices again later', async () => {
    seedToken('back')
    await run(60)
    useToken('back', 80)

    await run(90)
    expect(token('back').revokedAt).toBeNull()
    expect((await listApiTokens(db, 'u1'))[0]?.expiresAt).toBeNull()

    await run(140)
    expect(sent).toHaveLength(2)
    expect(token('back').noticeAt).toBe(day(140).toISOString())
  })

  test('never starts the countdown without a delivered notice', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    seedToken('idle')

    await run(60, async () => {
      throw new Error('mail down')
    })
    expect(token('idle').noticeAt).toBeNull()

    await expireUnusedApiTokens(db, {
      now: day(61),
      origin: 'https://artifactshare.com',
      sendEmail: null,
    })
    expect(token('idle').noticeAt).toBeNull()

    await run(62)
    expect(token('idle').noticeAt).toBe(day(62).toISOString())
  })

  test('ignores tokens the owner already revoked', async () => {
    seedToken('gone')
    sqlite.exec(
      "UPDATE api_tokens SET revoked_at = '2026-01-02T00:00:00.000Z' WHERE id = 'gone'",
    )
    await run(200)
    expect(sent).toEqual([])
    expect(token('gone').noticeAt).toBeNull()
  })
})
