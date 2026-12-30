import { sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { readFileSync } from 'node:fs'
import { renderToStaticMarkup } from 'react-dom/server'
import {
  createMemoryRouter,
  RouterProvider,
  UNSAFE_withComponentProps,
} from 'react-router'
import { beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ env: {} }))

const services = vi.hoisted(() => ({
  createApiTokenOnce: vi.fn(),
  listApiTokens: vi.fn(),
  revokeApiToken: vi.fn(),
  listCliRefreshCredentialFamilies: vi.fn(),
}))

const database = vi.hoisted(() => ({ current: null as unknown }))
vi.mock('~/services/db.server', () => ({ createDb: () => database.current }))
vi.mock('~/services/api-tokens.server', () => ({
  createApiTokenOnce: services.createApiTokenOnce,
  listApiTokens: services.listApiTokens,
  revokeApiToken: services.revokeApiToken,
}))

vi.mock('~/services/cli/cli-refresh-credentials.server', () => ({
  listCliRefreshCredentialFamilies: services.listCliRefreshCredentialFamilies,
}))
import { listAppSignIns } from '~/services/auth/app-sign-ins.server'
import { listMcpConnections } from '~/services/mcp/connections.server'
import { seedUser, seedWorkspace } from '~/test/db-seed-fixture'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import TokensRoute, { action, loader } from './tokens'

database.current = createMigratedInMemoryDb().db

const viewer = sessionUser({ id: 'current-user' })

function request(values: Record<string, string>) {
  const form = new FormData()
  for (const [key, value] of Object.entries(values)) form.set(key, value)
  return new Request('https://example.test/settings/tokens', {
    method: 'POST',
    body: form,
  })
}

describe('/settings/tokens actions', () => {
  beforeEach(() => vi.clearAllMocks())

  test('revokes one API token for the current user', async () => {
    services.revokeApiToken.mockResolvedValueOnce(true)
    const result = await action({
      request: request({ intent: 'revoke', tokenId: 'token-a' }),
      context: routeContext({ user: viewer }),
      params: {},
      url: new URL('https://example.test/settings/tokens'),
      pattern: '/settings/tokens',
    })
    expect(result.data).toEqual({ ok: true, code: 'revoked', intent: 'revoke' })
    expect(result.init?.status).toBe(200)
    expect(services.revokeApiToken).toHaveBeenCalledWith(
      database.current,
      'current-user',
      'token-a',
    )
  })

  test.each(['stale', 'failed'])(
    'returns a neutral or retryable result for a %s token',
    async (state) => {
      services.revokeApiToken.mockReset()
      const error = new TypeError('unavailable')
      if (state === 'stale')
        services.revokeApiToken.mockResolvedValueOnce(false)
      else services.revokeApiToken.mockRejectedValueOnce(error)
      const pending = action({
        request: request({ intent: 'revoke', tokenId: 'token-a' }),
        context: routeContext({ user: viewer }),
        params: {},
        url: new URL('https://example.test/settings/tokens'),
        pattern: '/settings/tokens',
      })
      if (state === 'failed')
        await expect(pending).rejects.toMatchObject({
          name: 'Error',
          cause: error,
        })
      else
        expect(await pending).toMatchObject({
          data: { ok: false, code: 'revoke-unavailable', intent: 'revoke' },
          init: { status: 404 },
        })
    },
  )
  test('does not dispatch a revoke without a token id', async () => {
    const result = await action({
      request: request({ intent: 'revoke' }),
      context: routeContext({ user: viewer }),
      params: {},
      url: new URL('https://example.test/settings/tokens'),
      pattern: '/settings/tokens',
    })

    expect(result.data).toEqual({
      ok: false,
      code: 'revoke-failed',
      intent: 'revoke',
    })
    expect(result.init?.status).toBe(400)
    expect(services.revokeApiToken).not.toHaveBeenCalled()
  })
})

test('disconnects only the app the person named, and rejects a request that names none', async () => {
  const { db, sqlite } = createMigratedInMemoryDb()
  database.current = db
  seedWorkspace(sqlite)
  seedUser(sqlite, 'current-user')
  sqlite.exec(`
    INSERT INTO oauthClient(id,clientId,name,redirectUris) VALUES ('c1','one','One','[]'),('c2','two','Two','[]');
    INSERT INTO oauthConsent(id,clientId,userId,scopes,createdAt) VALUES
      ('k1','one','current-user','[]','2026-01-01T00:00:00.000Z'),
      ('k2','two','current-user','[]','2026-01-01T00:00:00.000Z');
  `)
  const submit = async (values: Record<string, string>) =>
    (
      await action({
        request: request(values),
        context: routeContext({ user: viewer }),
        params: {},
        url: new URL('https://example.test/settings/tokens'),
        pattern: '/settings/tokens',
      })
    ).data
  const connections = async () =>
    (await listMcpConnections(db, 'current-user')).map(
      ({ clientId, access }) => [clientId, access],
    )

  expect(await submit({ intent: 'disconnect-mcp' })).toMatchObject({
    ok: false,
  })
  expect(
    await submit({ intent: 'set-mcp-access', clientId: 'one', access: 'all' }),
  ).toMatchObject({ ok: false, code: 'access-failed' })
  expect(await connections()).toEqual([
    ['one', 'write'],
    ['two', 'write'],
  ])

  await submit({ intent: 'set-mcp-access', clientId: 'two', access: 'read' })
  await submit({ intent: 'disconnect-mcp', clientId: 'one' })
  expect(await connections()).toEqual([['two', 'read']])
  await submit({ intent: 'disconnect-all-mcp' })
  expect(await connections()).toEqual([])
})

test('signs out one computer or all of them from the app', async () => {
  const { db, sqlite } = createMigratedInMemoryDb()
  seedWorkspace(sqlite)
  seedUser(sqlite, viewer.id)
  sqlite.exec(`
    INSERT INTO oauthClient(id,clientId,redirectUris) VALUES
      ('app','artifactshare-meetings','[]');
    INSERT INTO oauthRefreshToken(id,token,clientId,userId,scopes,expiresAt,authorizationCodeId) VALUES
      ('r1','t1','artifactshare-meetings','${viewer.id}','[]','2999-01-01T00:00:00.000Z','mac'),
      ('r2','t2','artifactshare-meetings','${viewer.id}','[]','2999-01-01T00:00:00.000Z','pc');
  `)
  const previous = database.current
  database.current = db
  const submit = (values: Record<string, string>) =>
    action({
      request: request(values),
      context: routeContext({ user: viewer }),
      params: {},
      url: new URL('https://example.test/settings/tokens'),
      pattern: '/settings/tokens',
    })
  const signedIn = async () =>
    (await listAppSignIns(db, viewer.id)).map((row) => row.id)
  try {
    expect(await submit({ intent: 'sign-out-app' })).toMatchObject({
      init: { status: 400 },
    })
    expect(await signedIn()).toEqual(['mac', 'pc'])
    await submit({ intent: 'sign-out-app', signInId: 'mac' })
    expect(await signedIn()).toEqual(['pc'])
    await submit({ intent: 'sign-out-all-apps' })
    expect(await signedIn()).toEqual([])
  } finally {
    database.current = previous
  }
})

test('loads both current-user metadata lists without stored credentials', async () => {
  const tokens = [
    {
      id: 'token-a',
      name: 'Automation',
      createdAt: '2026-01-01',
      lastUsedAt: null,
      expiresAt: null,
    },
  ]
  const cliFamilies = [
    {
      familyId: 'family-a',
      deviceName: null,
      publisherClientName: null,
      preset: 'unrestricted',
      createdAt: '2026-01-01',
      lastUsedAt: null,
      expiresAt: '2099-01-01',
    },
  ]
  services.listApiTokens.mockResolvedValue(tokens)
  services.listCliRefreshCredentialFamilies.mockResolvedValue(cliFamilies)
  const result = await loader({
    context: routeContext({ user: viewer }),
    params: {},
    url: new URL('https://example.test/settings/tokens'),
    pattern: '/settings/tokens',
    request: new Request('https://example.test/settings/tokens'),
  })
  expect(JSON.stringify(result)).toBe(
    JSON.stringify({
      tokens,
      createdToken: null,
      cliFamilies,
      mcpConnections: [],
      appSignIns: [],
    }),
  )
  expect(JSON.stringify(result)).not.toMatch(
    /token_hash|rotation_request_hash|secret/,
  )
  expect(services.listApiTokens).toHaveBeenCalledWith(
    database.current,
    'current-user',
  )
  expect(services.listCliRefreshCredentialFamilies).toHaveBeenCalledWith(
    database.current,
    'current-user',
  )
})
test('validates token names and returns a new one-time secret only on create', async () => {
  services.createApiTokenOnce.mockClear()
  for (const [name, key] of [
    ['', 'team.tokens.nameRequired'],
    ['   ', 'team.tokens.nameRequired'],
    ['x'.repeat(101), 'team.tokens.nameTooLong'],
  ])
    expect(
      await action({
        context: routeContext({ user: viewer }),
        params: {},
        url: new URL('https://example.test/settings/tokens'),
        pattern: '/settings/tokens',
        request: request({ intent: 'create', name: name! }),
      }),
    ).toMatchObject({
      data: {
        intent: 'create',
        result: { error: { fieldErrors: { name: [key] } } },
      },
      init: { status: 400 },
    })
  expect(services.createApiTokenOnce).not.toHaveBeenCalled()
  services.createApiTokenOnce.mockResolvedValue({
    kind: 'created',
    name: 'Automation',
    token: 'as_test_one_time',
  })
  expect(
    await action({
      context: routeContext({ user: viewer }),
      params: {},
      url: new URL('https://example.test/settings/tokens'),
      pattern: '/settings/tokens',
      request: request({ intent: 'create', name: ' Automation ' }),
    }),
  ).toMatchObject({
    data: {
      ok: true,
      intent: 'create',
      code: 'created',
      name: 'Automation',
      token: 'as_test_one_time',
    },
    init: { status: 200 },
  })
  expect(services.createApiTokenOnce).toHaveBeenCalledWith(
    database.current,
    'current-user',
    'Automation',
    undefined,
  )
})

test('a create the form already sent answers with the token it made and no secret', async () => {
  const key = '4f9a7c2e-1b3d-4e5f-8a6b-7c8d9e0f1a2b'
  services.createApiTokenOnce.mockResolvedValue({
    kind: 'already-created',
    id: 'token-a',
    name: 'Automation',
  })
  const reply = await action({
    context: routeContext({ user: viewer }),
    params: {},
    url: new URL('https://example.test/settings/tokens'),
    pattern: '/settings/tokens',
    request: request({
      intent: 'create',
      name: 'Automation',
      idempotencyKey: key,
    }),
  })
  expect(reply).toMatchObject({
    data: {
      ok: true,
      intent: 'create',
      code: 'already-created',
      id: 'token-a',
      name: 'Automation',
    },
    init: { status: 200 },
  })
  expect(JSON.stringify(reply)).not.toContain('token":')
  expect(reply.data).not.toMatchObject({ result: { reset: true } })
  expect(services.createApiTokenOnce).toHaveBeenLastCalledWith(
    database.current,
    'current-user',
    'Automation',
    key,
  )

  await action({
    context: routeContext({ user: viewer }),
    params: {},
    url: new URL('https://example.test/settings/tokens'),
    pattern: '/settings/tokens',
    request: request({
      intent: 'create',
      name: 'Automation',
      idempotencyKey: 'not-a-key',
    }),
  })
  expect(services.createApiTokenOnce).toHaveBeenLastCalledWith(
    database.current,
    'current-user',
    'Automation',
    undefined,
  )
})

// Unit imports do not run the framework's route-export transform. Guard its
// default-declaration boundary as well as rendering with router-owned data.
test('renders the tokens route with router-owned loader data', () => {
  const source = readFileSync(new URL('./tokens.tsx', import.meta.url), 'utf8')
  expect(source).toMatch(/^export default \w+/m)
  const router = createMemoryRouter(
    [
      {
        id: 'tokens',
        path: '/settings/tokens',
        Component: UNSAFE_withComponentProps(TokensRoute),
      },
    ],
    {
      initialEntries: ['/settings/tokens'],
      hydrationData: {
        loaderData: {
          tokens: {
            tokens: [
              {
                id: 'token-route',
                name: 'Route automation',
                createdAt: '2026-01-01',
                lastUsedAt: null,
                expiresAt: null,
              },
            ],
            mcpConnections: [],
            appSignIns: [],
            cliFamilies: [],
            createdToken: null,
          },
        },
      },
    },
  )
  try {
    const html = renderToStaticMarkup(<RouterProvider router={router} />)
    expect(html).toContain('Route automation')
    expect(html).toContain('Devices signed in with the CLI')
    expect(html).toContain('API tokens')
  } finally {
    router.dispose()
  }
})
