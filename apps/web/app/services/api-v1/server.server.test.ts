import { generateKeyPairSync, sign } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { oauthIssuer } from '~/lib/mcp-metadata'
import { seedUser, seedWorkspace } from '~/test/db-seed-fixture'
import {
  createD1MockFromSqliteRef,
  createMigratedInMemoryDb,
} from '~/test/sqlite-fixture'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))

vi.mock('cloudflare:workers', () => ({
  env: {
    DB: createD1MockFromSqliteRef(sqliteRef),
    BETTER_AUTH_SECRET: 'test-secret-with-enough-entropy-for-api-tests',
    BETTER_AUTH_URL: 'https://example.com',
  },
}))

import { env } from 'cloudflare:workers'
import { handleApiV1 } from './server.server'

const API = 'https://example.com/api/v1'
const APP = 'app-1'
const { privateKey, publicKey } = generateKeyPairSync('ed25519')

const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')

function token(claims: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000)
  const body = `${encode({ alg: 'EdDSA', kid: 'k1' })}.${encode({
    iss: oauthIssuer('https://example.com'),
    aud: API,
    sub: 'u1',
    azp: APP,
    scope: 'openid files:app',
    iat: now,
    exp: now + 900,
    ...claims,
  })}`
  return `${body}.${sign(null, Buffer.from(body), privateKey).toString('base64url')}`
}

function call(
  path: string,
  { bearer, method = 'GET' }: { bearer?: string; method?: string } = {},
) {
  return handleApiV1(
    new Request(`${API}${path}`, {
      method,
      headers: {
        'cf-connecting-ip': '203.0.113.7',
        ...(bearer && { authorization: `Bearer ${bearer}` }),
      },
    }),
  )
}

async function refusal(response: Response) {
  const { error } = (await response.json()) as {
    error: { code: string; request_id: string; details?: unknown }
  }
  expect(error.request_id).toBe(response.headers.get('X-Request-Id'))
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  return [response.status, error.code]
}

describe('/api/v1', () => {
  let sqlite: DatabaseSync
  let db: ReturnType<typeof createMigratedInMemoryDb>['db']
  const appLimit = vi.fn()
  const refusedLimit = vi.fn()
  const log = vi.spyOn(console, 'log')

  beforeEach(() => {
    const fixture = createMigratedInMemoryDb()
    sqlite = fixture.sqlite
    db = fixture.db
    sqliteRef.current = sqlite
    seedWorkspace(sqlite)
    seedUser(sqlite, 'u1')
    sqlite
      .prepare(
        'INSERT INTO jwks(id,publicKey,privateKey,createdAt) VALUES (?,?,?,?)',
      )
      .run(
        'k1',
        JSON.stringify(publicKey.export({ format: 'jwk' })),
        'unused',
        '2026-01-01T00:00:00.000Z',
      )
    sqlite.exec(`
      INSERT INTO oauthClient(id,clientId,redirectUris) VALUES ('c1','${APP}','[]');
      INSERT INTO oauthConsent(id,clientId,userId,scopes,createdAt) VALUES ('n1','${APP}','u1','[]','2026-01-01T00:00:00.000Z');
    `)
    appLimit.mockReset().mockResolvedValue({ success: true })
    refusedLimit.mockReset().mockResolvedValue({ success: true })
    log.mockReset()
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    Object.assign(env, {
      API_V1_RATELIMIT: { limit: appLimit },
      API_V1_REFUSED_RATELIMIT: { limit: refusedLimit },
    })
  })

  afterEach(async () => {
    sqliteRef.current = null
    await db.destroy()
  })

  test('tells an app who is signed in and what it may do', async () => {
    const response = await call('/connection', { bearer: token() })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      app: { id: APP },
      person: expect.objectContaining({ id: 'u1' }),
      workspace: expect.objectContaining({ id: expect.any(String) }),
      scopes: ['files:app'],
      features: { meetings: false },
    })
    expect(appLimit).toHaveBeenCalledExactlyOnceWith({ key: `${APP}:u1` })
    expect(refusedLimit).not.toHaveBeenCalled()
  })

  test.each([
    ['no token', () => undefined],
    ['a token for the MCP server', () => token({ aud: `${API}/../../mcp` })],
    ['an expired token', () => token({ exp: 1 })],
    ['a token of an app that is not connected', () => token({ azp: 'other' })],
    ['a token from before every app was cut', () => token({ iat: 1 })],
    ['a token somebody changed', () => `${token().slice(0, -8)}AAAAAAAA`],
  ])('refuses %s and counts it against the address', async (_, bearer) => {
    const response = await call('/connection', { bearer: bearer() })
    expect(await refusal(response)).toEqual([401, 'unauthenticated'])
    expect(response.headers.get('WWW-Authenticate')).toContain('Bearer')
    expect(refusedLimit).toHaveBeenCalledExactlyOnceWith({ key: '203.0.113.7' })
    expect(appLimit).not.toHaveBeenCalled()
  })

  test('refuses an app that was granted nothing here', async () => {
    const response = await call('/connection', {
      bearer: token({ scope: 'openid' }),
    })
    expect(await refusal(response)).toEqual([403, 'insufficient-scope'])
  })

  test('says how long to wait once the points are used up', async () => {
    appLimit.mockResolvedValue({ success: false })
    const response = await call('/connection', { bearer: token() })
    expect(response.headers.get('Retry-After')).toBe('60')
    expect(await refusal(response)).toEqual([429, 'rate-limited'])
  })

  test('stops an address that keeps sending bad tokens', async () => {
    refusedLimit.mockResolvedValue({ success: false })
    expect(await refusal(await call('/connection'))).toEqual([
      429,
      'rate-limited',
    ])
  })

  test('keeps answering when the counter fails', async () => {
    appLimit.mockRejectedValue(new Error('counter down'))
    expect((await call('/connection', { bearer: token() })).status).toBe(200)
  })

  test('asks the app to come back when the keys cannot be read', async () => {
    sqlite.exec('DROP TABLE jwks')
    const response = await call('/connection', { bearer: token() })
    expect(response.headers.get('Retry-After')).toBe('5')
    expect(await refusal(response)).toEqual([503, 'service-unavailable'])
  })

  test('answers an unexpected failure in the same shape', async () => {
    sqlite.exec('ALTER TABLE oauthConsent RENAME TO gone')
    expect(
      await refusal(await call('/connection', { bearer: token() })),
    ).toEqual([500, 'service-error'])
  })

  test('tells an unknown path from a wrong method', async () => {
    expect(await refusal(await call('/nothing'))).toEqual([
      404,
      'unknown-operation',
    ])
    expect(await refusal(await call('/%E0%A4%A'))).toEqual([
      404,
      'unknown-operation',
    ])
    const wrong = await call('/connection', { method: 'POST' })
    expect(wrong.headers.get('Allow')).toBe('GET')
    expect(await refusal(wrong)).toEqual([405, 'method-not-allowed'])
  })

  test('logs each call once without saying who made it', async () => {
    await call('/connection', { bearer: token() })
    expect(log).toHaveBeenCalledExactlyOnceWith(
      'artifactshare_api_v1_request',
      {
        operation: 'getConnection',
        app: APP,
        status: 200,
        code: null,
        durationMs: expect.any(Number),
        requestId: expect.any(String),
      },
    )
  })
})
