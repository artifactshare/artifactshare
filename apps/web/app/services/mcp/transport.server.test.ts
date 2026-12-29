import type { DatabaseSync } from 'node:sqlite'
import { Kysely } from 'kysely'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const d1 = vi.hoisted(() => ({
  statements: [] as string[],
  failing: null as RegExp | null,
}))
const mocks = vi.hoisted(() => ({
  env: {
    APP_ENV: 'development',
    BETTER_AUTH_URL: 'https://artifactshare.test',
    MCP_DEV_TOKEN: 'dev-token',
  } as Record<string, unknown>,
  verifyJwsAccessToken: vi.fn(),
  getLocalJwks: vi.fn(),
  serveMcpRequest: vi.fn(),
}))

vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  const database = createD1MockFromSqliteRef(sqliteRef)
  const trace = (sql: string, bound: { all: () => Promise<unknown> }) => {
    const all = async () => {
      if (d1.failing?.test(sql)) throw new Error('database unavailable')
      return (await bound.all()) as { results: unknown[] }
    }
    return {
      all,
      run: all,
      first: async () => (await all()).results[0] ?? null,
    }
  }
  mocks.env.DB = {
    prepare: (sql: string) => {
      d1.statements.push(sql)
      const prepared = database.prepare(sql)
      return {
        bind: (...parameters: unknown[]) =>
          trace(sql, prepared.bind(...parameters)),
        ...trace(sql, prepared),
      }
    },
    batch: (statements: Array<{ all: () => Promise<unknown> }>) =>
      Promise.all(statements.map((statement) => statement.all())),
  }
  return { env: mocks.env }
})

vi.mock('better-auth/oauth2', () => ({
  verifyJwsAccessToken: async (...args: unknown[]) => ({
    iat: 1_800_000_000,
    ...(await mocks.verifyJwsAccessToken(...args)),
  }),
}))

vi.mock('~/services/auth/auth.server', () => ({
  getLocalJwks: mocks.getLocalJwks,
}))

vi.mock('./server.server', () => ({
  serveMcpRequest: mocks.serveMcpRequest,
}))

import { handleMcpRequest } from './transport.server'

const AT = '2026-01-01T00:00:00.000Z'

function seedIdentity(
  options: {
    userId?: string
    oauthTokenVersion?: number
    session?: { id: string; userId: string; expiresAt?: string }
  } = {},
) {
  sqliteRef.current?.close()
  const fixture = createMigratedInMemoryDb()
  sqliteRef.current = fixture.sqlite
  fixture.sqlite.exec(`
    INSERT INTO workspaces (id, hd, name, created_at)
      VALUES ('ws1', 'example.com', 'Example', '${AT}');
  `)
  for (const id of new Set(
    [options.userId ?? 'u1', 'dev-user', options.session?.userId].filter(
      (value): value is string => Boolean(value),
    ),
  ))
    fixture.sqlite
      .prepare(
        `INSERT INTO users (
          id, email, email_verified, name, created_at, updated_at,
          workspace_id, oauth_token_version
        ) VALUES (?, ?, 1, ?, ?, ?, 'ws1', ?)`,
      )
      .run(
        id,
        `${id}@example.com`,
        id,
        AT,
        AT,
        id === (options.userId ?? 'u1') ? (options.oauthTokenVersion ?? 0) : 0,
      )
  fixture.sqlite.exec(
    "INSERT INTO oauthClient (id, clientId, redirectUris) VALUES ('c1', 'client-1', '[]')",
  )
  fixture.sqlite
    .prepare(
      "INSERT INTO oauthConsent (id, clientId, userId, scopes, createdAt) VALUES ('k1', 'client-1', ?, '[]', ?)",
    )
    .run(options.userId ?? 'u1', AT)
  if (options.session)
    fixture.sqlite
      .prepare(
        `INSERT INTO sessions (
          id, user_id, token, expires_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?)`,
      )
      .run(
        options.session.id,
        options.session.userId,
        `token-${options.session.id}`,
        options.session.expiresAt ?? '2099-01-01T00:00:00.000Z',
        AT,
        AT,
      )
  return fixture
}

const executionContext = {
  waitUntil: vi.fn(),
} as unknown as ExecutionContext

function mcpRequest(token = 'oauth-token') {
  return new Request('https://artifactshare.test/mcp', {
    method: 'POST',
    headers: { authorization: `Bearer ${token}` },
  })
}

let destroyCalls = 0

beforeEach(() => {
  d1.statements.length = 0
  d1.failing = null
  destroyCalls = 0
  vi.spyOn(Kysely.prototype, 'destroy').mockImplementation(async function (
    this: Kysely<never>,
  ) {
    destroyCalls += 1
  })
  seedIdentity()
  mocks.env.APP_ENV = 'development'
  mocks.env.BETTER_AUTH_URL = 'https://artifactshare.test'
  mocks.env.MCP_DEV_TOKEN = 'dev-token'
  delete mocks.env.FLAGS
  delete mocks.env.DEV_FLAGS

  mocks.verifyJwsAccessToken.mockReset()
  mocks.getLocalJwks.mockReset()
  mocks.serveMcpRequest.mockReset()

  mocks.verifyJwsAccessToken.mockResolvedValue({
    sub: 'verified-user',
    azp: 'client-1',
    scope: 'openid profile',
  })
  mocks.serveMcpRequest.mockResolvedValue(
    new Response('handled', { status: 200 }),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  sqliteRef.current?.close()
  sqliteRef.current = null
})

describe('handleMcpRequest method guard', () => {
  test.each(['GET', 'DELETE', 'OPTIONS', 'HEAD', 'PUT'])(
    'rejects %s before auth and transport setup',
    async (method) => {
      const response = await handleMcpRequest(
        new Request('https://artifactshare.test/mcp', {
          method,
          headers: {
            accept: 'text/event-stream',
            authorization: 'Bearer dev-token',
          },
        }),
        executionContext,
      )

      expect(response.status).toBe(405)
      expect(response.headers.get('Allow')).toBe('POST')
      expect(mocks.verifyJwsAccessToken).not.toHaveBeenCalled()
      expect(mocks.getLocalJwks).not.toHaveBeenCalled()
      expect(d1.statements).toEqual([])
    },
  )

  test('keeps POST on the existing authentication path', async () => {
    const response = await handleMcpRequest(
      new Request('https://artifactshare.test/mcp', { method: 'POST' }),
      executionContext,
    )

    expect(response.status).toBe(401)
    expect(response.headers.get('WWW-Authenticate')).toContain(
      'https://artifactshare.test/.well-known/oauth-protected-resource/mcp',
    )
  })
})

describe('handleMcpRequest product scope enforcement', () => {
  test.each([
    { name: 'legacy-only', scope: 'openid profile email offline_access' },
    { name: 'missing', scope: undefined },
    { name: 'empty', scope: '' },
    { name: 'non-string', scope: ['artifactshare:access'] },
    { name: 'prefixed lookalike', scope: 'openid xartifactshare:access' },
    { name: 'suffixed lookalike', scope: 'artifactshare:access-more openid' },
  ])('returns 403 before MCP handling for $name scopes', async ({ scope }) => {
    mocks.verifyJwsAccessToken.mockResolvedValue({
      sub: 'verified-user',
      azp: 'client-1',
      scope,
    })
    const response = await handleMcpRequest(mcpRequest(), executionContext)

    expect(response.status).toBe(403)
    await expect(response.text()).resolves.toBe('Forbidden')
    expect(response.headers.get('WWW-Authenticate')).toBe(
      'Bearer error="insufficient_scope", scope="artifactshare:access", resource_metadata="https://artifactshare.test/.well-known/oauth-protected-resource/mcp"',
    )
    expect(d1.statements).toEqual([])
    expect(mocks.serveMcpRequest).not.toHaveBeenCalled()
  })

  test('allows an exact product scope and preserves complete identity and scopes', async () => {
    mocks.verifyJwsAccessToken.mockResolvedValue({
      sub: ' verified-user ',
      azp: 'client-1',
      scope: 'openid artifactshare:access offline_access',
    })
    seedIdentity({ userId: ' verified-user ' })

    const response = await handleMcpRequest(mcpRequest(), executionContext)

    expect(response.status).toBe(200)
    await expect(response.text()).resolves.toBe('handled')
    expect(mocks.serveMcpRequest).toHaveBeenCalledWith(
      expect.any(Request),
      expect.objectContaining({
        identity: {
          userId: ' verified-user ',
          clientId: 'client-1',
          scopes: ['openid', 'artifactshare:access', 'offline_access'],
          mode: 'oauth',
        },
      }),
    )
  })

  test.each([
    {
      name: 'missing FLAGS',
      environment: {},
    },
    {
      name: 'default off',
      environment: { FLAGS: { getBooleanValue: vi.fn() } },
    },
    {
      name: 'evaluation failure',
      environment: { FLAGS: { getBooleanValue: vi.fn() } },
    },
  ])(
    '$name cannot relax missing product scope authorization',
    async ({ environment }) => {
      Object.assign(mocks.env, environment)
      mocks.verifyJwsAccessToken.mockResolvedValue({
        sub: 'verified-user',
        azp: 'client-1',
        scope: 'openid profile',
      })

      const response = await handleMcpRequest(mcpRequest(), executionContext)

      expect(response.status).toBe(403)
      expect(d1.statements).toEqual([])
      expect(mocks.serveMcpRequest).not.toHaveBeenCalled()
    },
  )

  test.each([undefined, 42, '', '  \t'])(
    'rejects invalid subject %s',
    async (sub) => {
      mocks.verifyJwsAccessToken.mockResolvedValue({
        sub,
        azp: 'client-1',
        scope: 'artifactshare:access',
      })
      expect(
        (await handleMcpRequest(mcpRequest(), executionContext)).status,
      ).toBe(401)
      expect(mocks.serveMcpRequest).not.toHaveBeenCalled()
      expect(destroyCalls).toBe(1)
    },
  )

  test.each([null, '0', -1, 0.5, Number.MAX_SAFE_INTEGER + 1, {}, 1])(
    'rejects malformed or stale version %s',
    async (oauth_token_version) => {
      mocks.verifyJwsAccessToken.mockResolvedValue({
        sub: 'u1',
        azp: 'client-1',
        scope: 'artifactshare:access',
        oauth_token_version,
      })
      expect(
        (await handleMcpRequest(mcpRequest(), executionContext)).status,
      ).toBe(401)
      expect(mocks.serveMcpRequest).not.toHaveBeenCalled()
      expect(destroyCalls).toBe(1)
    },
  )

  test.each(['missing', 'failure', 'advanced'])(
    'fails closed for %s user version lookup',
    async (scenario) => {
      mocks.verifyJwsAccessToken.mockResolvedValue({
        sub: 'u1',
        azp: 'client-1',
        scope: 'artifactshare:access',
      })
      if (scenario === 'failure') d1.failing = /from "users"/
      else if (scenario === 'missing') seedIdentity({ userId: 'someone-else' })
      else seedIdentity({ oauthTokenVersion: 1 })
      const response = await handleMcpRequest(mcpRequest(), executionContext)
      expect(response.status).toBe(scenario === 'failure' ? 503 : 401)
      expect(response.headers.has('WWW-Authenticate')).toBe(
        scenario !== 'failure',
      )
      expect(mocks.serveMcpRequest).not.toHaveBeenCalled()
      expect(destroyCalls).toBe(1)
    },
  )

  test('a disconnected app is refused with the token it already holds', async () => {
    mocks.verifyJwsAccessToken.mockResolvedValue({
      sub: 'u1',
      azp: 'client-1',
      scope: 'artifactshare:access',
    })
    const { sqlite } = seedIdentity()
    const call = async () =>
      (await handleMcpRequest(mcpRequest(), executionContext)).status
    expect(await call()).toBe(200)
    sqlite.exec('DELETE FROM oauthConsent')
    expect(await call()).toBe(401)
  })

  test.each([false, true])(
    'serves readOnly %s as the person chose',
    async (readOnly) => {
      mocks.verifyJwsAccessToken.mockResolvedValue({
        sub: 'u1',
        azp: 'client-1',
        scope: 'artifactshare:access',
      })
      const { sqlite } = seedIdentity()
      if (readOnly)
        sqlite.exec(
          `INSERT INTO mcp_read_only_connections VALUES ('u1', 'client-1', '${AT}')`,
        )
      await handleMcpRequest(mcpRequest(), executionContext)
      expect(mocks.serveMcpRequest).toHaveBeenCalledWith(
        expect.any(Request),
        expect.objectContaining({ readOnly }),
      )
    },
  )

  test('accepts a fresh version without a session claim and shares the connection', async () => {
    mocks.verifyJwsAccessToken.mockResolvedValue({
      sub: 'u1',
      azp: 'client-1',
      scope: 'artifactshare:access',
      oauth_token_version: 1,
    })
    seedIdentity({ oauthTokenVersion: 1 })
    expect(
      (await handleMcpRequest(mcpRequest(), executionContext)).status,
    ).toBe(200)
    expect(mocks.serveMcpRequest).toHaveBeenCalledOnce()
    expect(mocks.serveMcpRequest.mock.calls[0]?.[1].db).toBeInstanceOf(Kysely)
    expect(destroyCalls).toBe(1)
  })

  test.each([
    { name: 'missing', session: undefined, status: 401 },
    {
      name: 'another user',
      session: { id: 'session-1', userId: 'other-user' },
      status: 401,
    },
    {
      name: 'expired but existing',
      session: {
        id: 'session-1',
        userId: 'u1',
        expiresAt: '2000-01-01T00:00:00.000Z',
      },
      status: 200,
    },
  ])('checks a $name session binding', async ({ session, status }) => {
    mocks.verifyJwsAccessToken.mockResolvedValue({
      sub: 'u1',
      azp: 'client-1',
      scope: 'artifactshare:access',
      sid: 'session-1',
    })
    seedIdentity({ session })

    expect(
      (await handleMcpRequest(mcpRequest(), executionContext)).status,
    ).toBe(status)
    expect(
      d1.statements.filter((statement) =>
        statement.includes('from "sessions"'),
      ),
    ).toEqual(['select "user_id" from "sessions" where "id" = ?'])
    expect(mocks.serveMcpRequest).toHaveBeenCalledTimes(status === 200 ? 1 : 0)
    expect(destroyCalls).toBe(1)
  })

  test.each([undefined, null])('accepts an unbound sid %s', async (sid) => {
    mocks.verifyJwsAccessToken.mockResolvedValue({
      sub: 'u1',
      azp: 'client-1',
      scope: 'artifactshare:access',
      sid,
    })
    expect(
      (await handleMcpRequest(mcpRequest(), executionContext)).status,
    ).toBe(200)
    expect(d1.statements).not.toContain(
      'select "user_id" from "sessions" where "id" = ?',
    )
    expect(d1.statements.length).toBeGreaterThan(0)
  })

  test.each(['', ' ', 42, {}])('rejects malformed sid %s', async (sid) => {
    mocks.verifyJwsAccessToken.mockResolvedValue({
      sub: 'u1',
      azp: 'client-1',
      scope: 'artifactshare:access',
      sid,
    })
    expect(
      (await handleMcpRequest(mcpRequest(), executionContext)).status,
    ).toBe(401)
    expect(mocks.serveMcpRequest).not.toHaveBeenCalled()
  })

  test('fails closed when the session lookup fails', async () => {
    mocks.verifyJwsAccessToken.mockResolvedValue({
      sub: 'u1',
      azp: 'client-1',
      scope: 'artifactshare:access',
      sid: 'session-1',
    })
    seedIdentity({ session: { id: 'session-1', userId: 'u1' } })
    d1.failing = /from "sessions"/
    expect(
      (await handleMcpRequest(mcpRequest(), executionContext)).status,
    ).toBe(503)
    expect(mocks.serveMcpRequest).not.toHaveBeenCalled()
    expect(destroyCalls).toBe(1)
  })

  test('asks the client to retry, not to sign in again, when the keys cannot be read', async () => {
    mocks.getLocalJwks.mockRejectedValue(new Error('D1 is overloaded'))
    mocks.verifyJwsAccessToken.mockImplementation(
      (_token: string, options: { jwksFetch: () => Promise<unknown> }) =>
        options.jwksFetch(),
    )

    const response = await handleMcpRequest(mcpRequest(), executionContext)

    expect(response.status).toBe(503)
    expect(response.headers.has('WWW-Authenticate')).toBe(false)
    expect(mocks.serveMcpRequest).not.toHaveBeenCalled()
  })

  test('invalid token returns 401 without Flagship evaluation or MCP handling', async () => {
    mocks.verifyJwsAccessToken.mockRejectedValue(new Error('invalid token'))

    const response = await handleMcpRequest(mcpRequest(), executionContext)

    expect(response.status).toBe(401)
    expect(d1.statements).toEqual([])
  })

  test('missing client identity returns 401 without Flagship evaluation', async () => {
    mocks.verifyJwsAccessToken.mockResolvedValue({
      sub: 'verified-user',
      scope: 'artifactshare:access',
    })

    const response = await handleMcpRequest(mcpRequest(), executionContext)

    expect(response.status).toBe(401)
    expect(d1.statements).toEqual([])
  })

  test('production does not allow the fixed development token to bypass OAuth', async () => {
    mocks.env.APP_ENV = 'production'
    mocks.verifyJwsAccessToken.mockRejectedValue(new Error('invalid token'))

    const response = await handleMcpRequest(
      mcpRequest('dev-token'),
      executionContext,
    )

    expect(response.status).toBe(401)
    expect(mocks.verifyJwsAccessToken).toHaveBeenCalledWith(
      'dev-token',
      expect.any(Object),
    )
    expect(d1.statements).toEqual([])
  })

  test('non-production fixed development token keeps bypassing OAuth and Flagship', async () => {
    const response = await handleMcpRequest(
      mcpRequest('dev-token'),
      executionContext,
    )

    expect(response.status).toBe(200)
    expect(mocks.verifyJwsAccessToken).not.toHaveBeenCalled()
    expect(mocks.serveMcpRequest).toHaveBeenCalledWith(
      expect.any(Request),
      expect.objectContaining({
        identity: {
          userId: 'dev-user',
          clientId: null,
          scopes: ['openid', 'artifactshare:access'],
          mode: 'dev',
        },
      }),
    )
  })
})
