import { createHash, createHmac } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { seedSession, seedUser, seedWorkspace } from '~/test/db-seed-fixture'
import {
  createD1MockFromSqliteRef,
  createMigratedInMemoryDb,
} from '~/test/sqlite-fixture'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const authSecret = vi.hoisted(
  () => 'test-secret-with-enough-entropy-for-app-tests',
)

vi.mock('cloudflare:workers', () => ({
  env: {
    DB: createD1MockFromSqliteRef(sqliteRef),
    BETTER_AUTH_SECRET: authSecret,
    BETTER_AUTH_URL: 'https://example.com',
  },
}))

import { handleApiV1 } from '~/services/api-v1/server.server'
import { handleAuthRequest } from './auth.server'

const AUTH = 'https://example.com/api/auth/oauth2'
const APP = 'artifactshare-meetings'
const REDIRECT = 'http://127.0.0.1:53124/callback'
const SCOPE = 'offline_access files:app meetings:write'
const VERIFIER = 'installed-app-pkce-verifier-with-enough-characters'

type Tokens = {
  access_token: string
  refresh_token: string
  expires_in: number
}

describe('signing in to an installed app', () => {
  let sqlite: DatabaseSync
  let db: ReturnType<typeof createMigratedInMemoryDb>['db']
  let cookie: string

  beforeEach(() => {
    const fixture = createMigratedInMemoryDb()
    sqlite = fixture.sqlite
    db = fixture.db
    sqliteRef.current = sqlite
    seedWorkspace(sqlite)
    seedUser(sqlite, 'u1')
    sqlite.exec(`INSERT INTO oauthResource (id, identifier, name)
      VALUES ('mcp-example', 'https://example.com/mcp', 'MCP')`)
    seedSession(sqlite, 'u1', 'app-session')
    const signature = createHmac('sha256', authSecret)
      .update('app-session')
      .digest('base64')
    cookie = `__Secure-better-auth.session_token=${encodeURIComponent(`app-session.${signature}`)}`
    vi.spyOn(console, 'log').mockImplementation(() => {})
  })

  afterEach(async () => {
    vi.useRealTimers()
    sqliteRef.current = null
    await db.destroy()
  })

  async function authorize(fields: Record<string, string> = {}) {
    const query = new URLSearchParams({
      response_type: 'code',
      client_id: APP,
      redirect_uri: REDIRECT,
      scope: SCOPE,
      state: 'app-state',
      code_challenge: createHash('sha256').update(VERIFIER).digest('base64url'),
      code_challenge_method: 'S256',
      ...fields,
    })
    const response = await handleAuthRequest(
      new Request(`${AUTH}/authorize?${query}`, { headers: { cookie } }),
    )
    return new URL(response.headers.get('location')!, 'https://example.com')
  }

  function token(fields: Record<string, string>) {
    return handleAuthRequest(
      new Request(`${AUTH}/token`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ client_id: APP, ...fields }),
      }),
    )
  }

  async function signIn(deviceName: string) {
    const consent = await authorize()
    expect(consent.pathname).toBe('/consent')
    const accepted = await handleAuthRequest(
      new Request(`${AUTH}/consent`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          origin: 'https://example.com',
          cookie,
        },
        body: JSON.stringify({
          accept: true,
          oauth_query: consent.searchParams.toString(),
        }),
      }),
    )
    const { url } = (await accepted.json()) as { url: string }
    const callback = new URL(url)
    expect(callback.origin + callback.pathname).toBe(REDIRECT)
    const response = await token({
      grant_type: 'authorization_code',
      code: callback.searchParams.get('code')!,
      redirect_uri: REDIRECT,
      code_verifier: VERIFIER,
      device_name: deviceName,
    })
    expect(response.status).toBe(200)
    return (await response.json()) as Tokens
  }

  const refresh = (refreshToken: string) =>
    token({ grant_type: 'refresh_token', refresh_token: refreshToken })

  test('gives a short key that works on /api/v1 and names the computer', async () => {
    const tokens = await signIn(' Office\u0000 Mac ')
    expect(tokens.expires_in).toBe(900)

    const response = await handleApiV1(
      new Request('https://example.com/api/v1/connection', {
        headers: { authorization: `Bearer ${tokens.access_token}` },
      }),
    )
    expect(await response.json()).toMatchObject({
      app: { id: APP },
      person: { id: 'u1' },
      scopes: ['files:app', 'meetings:write'],
    })
    expect(
      sqlite
        .prepare(
          `SELECT app.name, app.user_id, app.client_id FROM app_installations app
           JOIN oauthRefreshToken token ON token.authorizationCodeId = app.id`,
        )
        .all(),
    ).toEqual([{ name: 'Office Mac', user_id: 'u1', client_id: APP }])
  })

  test('asks for consent on every computer', async () => {
    await signIn('First')
    await signIn('Second')
    expect((await authorize({ prompt: 'none' })).pathname).toBe('/consent')
    expect(
      sqlite.prepare('SELECT name FROM app_installations ORDER BY name').all(),
    ).toEqual([{ name: 'First' }, { name: 'Second' }])
  })

  test('answers a repeated refresh and stays signed in for 180 days', async () => {
    const { refresh_token: first } = await signIn('Mac')
    const [one, two] = [await refresh(first), await refresh(first)]
    const next = ((await one.json()) as Tokens).refresh_token
    expect(((await two.json()) as Tokens).refresh_token).toBe(next)

    vi.useFakeTimers({
      now: Date.now() + 179 * 86_400_000,
      toFake: ['Date'],
    })
    expect((await refresh(next)).status).toBe(200)
  })

  test('cannot reach the MCP server or return to another address', async () => {
    const foreign = await authorize({ resource: 'https://example.com/mcp' })
    expect(foreign.searchParams.get('error')).toBe('invalid_target')
    const elsewhere = await authorize({ redirect_uri: 'https://evil.example/' })
    expect(elsewhere.origin).toBe('https://example.com')
    expect(elsewhere.pathname).not.toBe('/consent')
  })

  test('does not hand the scopes to an app that registers itself', async () => {
    const register = (scope?: string) =>
      handleAuthRequest(
        new Request(`${AUTH}/register`, {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            redirect_uris: ['https://client.example/callback'],
            token_endpoint_auth_method: 'none',
            ...(scope && { scope }),
          }),
        }),
      )
    const plain = (await (await register()).json()) as { scope: string }
    expect(plain.scope).toContain('artifactshare:access')
    expect(plain.scope).not.toContain('files:app')
    expect((await register('files:app')).status).toBe(400)
  })
})
