import type { DatabaseSync } from 'node:sqlite'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { seedUser, seedWorkspace } from '~/test/db-seed-fixture'
import {
  createD1MockFromSqliteRef,
  createMigratedInMemoryDb,
} from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'

const sqliteRef = vi.hoisted(() => ({
  current: null as DatabaseSync | null,
}))

vi.mock('cloudflare:workers', () => ({
  env: {
    DB: createD1MockFromSqliteRef(sqliteRef),
    BETTER_AUTH_SECRET: 'test-secret-with-enough-entropy-for-sign-in-events',
    BETTER_AUTH_URL: 'https://example.com',
    GOOGLE_CLIENT_ID: 'google-client',
    GOOGLE_CLIENT_SECRET: 'secret',
  },
}))

import { createAuth } from './auth.server'
import { cleanupExpiredSignInEvents } from './sign-in-events.server'

const EMAIL = 'member@example.com'
const IP = '203.0.113.7'

let sqlite: DatabaseSync
let db: Kysely<DB>

beforeEach(() => {
  const fixture = createMigratedInMemoryDb()
  sqlite = fixture.sqlite
  db = fixture.db
  sqliteRef.current = sqlite
  seedWorkspace(sqlite)
  seedUser(sqlite, 'u1')
  sqlite
    .prepare("UPDATE users SET email = ?, email_verified = 1 WHERE id = 'u1'")
    .run(EMAIL)
})

afterEach(async () => {
  vi.unstubAllGlobals()
  sqliteRef.current = null
  await db.destroy()
})

function events() {
  return db
    .selectFrom('sign_in_events')
    .select(['kind', 'method', 'user_id', 'reason', 'ip_address'])
    .orderBy('created_at')
    .orderBy(db.dynamic.ref('rowid'))
    .execute()
}

function post(path: string, body: unknown, cookie?: string) {
  return createAuth().handler(
    new Request(`https://example.com/api/auth${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: 'https://example.com',
        'cf-connecting-ip': IP,
        ...(cookie ? { cookie } : {}),
      },
      body: JSON.stringify(body),
    }),
  )
}

function get(path: string, cookie = '') {
  return createAuth().handler(
    new Request(`https://example.com/api/auth${path}`, {
      headers: { cookie, 'cf-connecting-ip': IP },
    }),
  )
}

function cookiesOf(response: Response) {
  return response.headers
    .getSetCookie()
    .map((cookie) => cookie.split(';')[0])
    .join('; ')
}

function seedCode(email: string) {
  const now = new Date()
  sqlite
    .prepare(
      `INSERT INTO verifications (id, identifier, value, expires_at, created_at, updated_at)
       VALUES (?, ?, '123456:0', ?, ?, ?)`,
    )
    .run(
      crypto.randomUUID(),
      `sign-in-otp-${email}`,
      new Date(now.getTime() + 600_000).toISOString(),
      now.toISOString(),
      now.toISOString(),
    )
}

async function signInWithCode() {
  seedCode(EMAIL)
  const response = await post('/sign-in/email-otp', {
    email: EMAIL,
    otp: '123456',
  })
  expect(response.status).toBe(200)
  return cookiesOf(response)
}

async function startGoogle() {
  const response = await post('/sign-in/social', {
    provider: 'google',
    callbackURL: '/',
    errorCallbackURL: '/sign-in?next=%2F',
  })
  const { url } = (await response.json()) as { url: string }
  return {
    state: new URL(url).searchParams.get('state')!,
    nonce: new URL(url).searchParams.get('nonce'),
    cookie: cookiesOf(response),
  }
}

describe('sign-in events', () => {
  test('records an email-code sign-in and the sign-out that ends it', async () => {
    const cookie = await signInWithCode()
    expect((await post('/sign-out', {}, cookie)).status).toBe(200)

    expect(await events()).toEqual([
      {
        kind: 'sign_in',
        method: 'email',
        user_id: 'u1',
        reason: null,
        ip_address: IP,
      },
      {
        kind: 'sign_out',
        method: null,
        user_id: 'u1',
        reason: null,
        ip_address: IP,
      },
    ])
  })

  test('names the user a wrong code was tried against', async () => {
    seedCode(EMAIL)
    const response = await post('/sign-in/email-otp', {
      email: 'Member@Example.com',
      otp: '000000',
    })

    expect(response.status).toBe(400)
    expect(await events()).toEqual([
      {
        kind: 'sign_in_failed',
        method: 'email',
        user_id: 'u1',
        reason: 'INVALID_OTP',
        ip_address: IP,
      },
    ])
  })

  test('keeps the typed address of a stranger out of the record', async () => {
    seedCode('stranger@example.com')
    await post('/sign-in/email-otp', {
      email: 'stranger@example.com',
      otp: '000000',
    })

    const rows = await db.selectFrom('sign_in_events').selectAll().execute()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ kind: 'sign_in_failed', user_id: null })
    expect(JSON.stringify(rows)).not.toContain('stranger')
  })

  test('records a Google sign-in', async () => {
    const { state, nonce, cookie } = await startGoogle()
    const now = Math.floor(Date.now() / 1000)
    const segment = (value: unknown) =>
      Buffer.from(JSON.stringify(value)).toString('base64url')
    const idToken = `${segment({ alg: 'RS256', typ: 'JWT' })}.${segment({
      iss: 'https://accounts.google.com',
      aud: 'google-client',
      sub: 'google-user',
      email: EMAIL,
      email_verified: true,
      name: 'Member',
      iat: now,
      exp: now + 600,
      ...(nonce ? { nonce } : {}),
    })}.sig`
    vi.stubGlobal(
      'fetch',
      vi.fn(async () =>
        Response.json({
          access_token: 'access',
          id_token: idToken,
          token_type: 'Bearer',
          expires_in: 600,
        }),
      ),
    )

    const response = await get(
      `/callback/google?code=code&state=${state}`,
      cookie,
    )

    expect(response.headers.get('location')).toBe('/')
    expect(await events()).toEqual([
      {
        kind: 'sign_in',
        method: 'google',
        user_id: 'u1',
        reason: null,
        ip_address: IP,
      },
    ])
  })

  test('records a Google sign-in the person cancelled, and not the redirect that started it', async () => {
    const { state, cookie } = await startGoogle()
    expect(await events()).toEqual([])

    const response = await get(
      `/callback/google?error=access_denied&state=${state}`,
      cookie,
    )

    expect(response.status).toBe(302)
    expect(await events()).toEqual([
      {
        kind: 'sign_in_failed',
        method: 'google',
        user_id: null,
        reason: 'access_denied',
        ip_address: IP,
      },
    ])
  })

  test('does not count a sign-out without a session, or a session ended another way', async () => {
    await post('/sign-out', {})
    const cookie = await signInWithCode()
    expect((await post('/revoke-sessions', {}, cookie)).status).toBe(200)

    expect((await events()).map((event) => event.kind)).toEqual(['sign_in'])
  })

  test.each(['/email-otp/check-verification-otp', '/link-social'])(
    'offers no way around the record through %s',
    async (path) => {
      const cookie = await signInWithCode()
      seedCode(EMAIL)

      const response = await post(
        path,
        { email: EMAIL, otp: '000000', type: 'sign-in', provider: 'google' },
        cookie,
      )

      expect(response.status).toBe(404)
    },
  )

  test('lets the person in when the record cannot be written', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    sqlite.exec('DROP TABLE sign_in_events')

    await signInWithCode()

    expect(error).toHaveBeenCalled()
    error.mockRestore()
  })

  test('erases the record with the user', async () => {
    await signInWithCode()
    sqlite.exec("DELETE FROM users WHERE id = 'u1'")

    expect(await events()).toEqual([])
  })

  test('deletes a record on its 400th day', async () => {
    await signInWithCode()
    const { created_at } = await db
      .selectFrom('sign_in_events')
      .select('created_at')
      .executeTakeFirstOrThrow()
    const day = (days: number) =>
      new Date(Date.parse(created_at) + days * 86_400_000)

    await cleanupExpiredSignInEvents(db, day(399))
    expect(await events()).toHaveLength(1)
    await cleanupExpiredSignInEvents(db, day(400))
    expect(await events()).toEqual([])
  })
})
