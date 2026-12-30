import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { MCP_OAUTH_SCOPES } from '~/lib/mcp-metadata'

const mocks = vi.hoisted(() => ({
  betterAuth: vi.fn(),
  oauthProvider: vi.fn((options: unknown) => ({ options })),
}))

vi.mock('cloudflare:workers', () => ({
  env: {
    DB: {},
    BETTER_AUTH_SECRET: 'test-secret',
    BETTER_AUTH_URL: 'https://artifactshare.test',
  },
}))
vi.mock('better-auth', () => ({ betterAuth: mocks.betterAuth }))
vi.mock('better-auth/plugins', () => ({
  deviceAuthorization: vi.fn(() => ({})),
  emailOTP: vi.fn(() => ({})),
  jwt: vi.fn(() => ({})),
  lastLoginMethod: vi.fn(() => ({})),
}))
vi.mock('@better-auth/oauth-provider', () => ({
  oauthProvider: mocks.oauthProvider,
  oauthProviderAuthServerMetadata:
    (auth: { api: { getOAuthServerConfig: () => Promise<Response> } }) => () =>
      auth.api.getOAuthServerConfig(),
}))

const request = () => new Request('https://artifactshare.test/api/auth/x')

/** Loads the module with every Better Auth call answered by `answer`. */
async function loadAuth(
  answer: () => Promise<unknown>,
  $context: Promise<unknown> = Promise.resolve({}),
) {
  vi.resetModules()
  mocks.betterAuth.mockReset().mockReturnValue({
    $context,
    handler: answer,
    api: { getSession: answer, getJwks: answer, getOAuthServerConfig: answer },
  })
  return await import('./auth.server')
}

type Auth = Awaited<ReturnType<typeof loadAuth>>
const calls: Array<[route: string, call: (auth: Auth) => Promise<unknown>]> = [
  ['auth.handler', (auth) => auth.handleAuthRequest(request())],
  ['oauth.metadata', (auth) => auth.oauthAuthServerMetadataHandler(request())],
  ['jwks', (auth) => auth.getLocalJwks()],
  ['getSession', (auth) => auth.getBrowserSessionContext(request())],
]

beforeEach(() => {
  mocks.oauthProvider.mockClear()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.useFakeTimers()
})
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
})

test('gives a self-registered app only the MCP scopes, for 30 days', async () => {
  await loadAuth(() => Promise.resolve(null))

  expect(mocks.oauthProvider).toHaveBeenCalledWith(
    expect.objectContaining({
      clientRegistrationAllowedScopes: [...MCP_OAUTH_SCOPES],
      resources: [
        {
          identifier: expect.stringMatching(/\/mcp$/),
          refreshTokenTtl: 30 * 86_400,
        },
      ],
      advertisedMetadata: { scopes_supported: [...MCP_OAUTH_SCOPES] },
    }),
  )
})

describe.each(calls)('%s', (route, call) => {
  test('a prompt answer is passed on and logs nothing', async () => {
    const auth = await loadAuth(() => Promise.resolve(null))

    await expect(call(auth)).resolves.toBeNull()
    await vi.advanceTimersByTimeAsync(60_000)

    expect(console.warn).not.toHaveBeenCalled()
  })

  test('a slow answer is waited for, asked once, and recorded once', async () => {
    const answer = vi.fn(
      () => new Promise((resolve) => setTimeout(() => resolve(null), 20_000)),
    )
    const auth = await loadAuth(answer)

    const result = call(auth)
    await vi.advanceTimersByTimeAsync(20_000)

    await expect(result).resolves.toBeNull()
    expect(answer).toHaveBeenCalledTimes(1)
    expect(mocks.betterAuth).toHaveBeenCalledTimes(1)
    expect(vi.mocked(console.warn).mock.calls).toEqual([
      ['artifactshare_auth_slow', { route }],
    ])
  })

  test.each([
    ['finished', Promise.resolve({}), true],
    ['stuck', new Promise(() => {}), false],
  ])(
    'a missing answer is reported with %s initialization',
    async (_name, $context, initReady) => {
      const auth = await loadAuth(() => new Promise(() => {}), $context)

      const result = call(auth).catch((error: unknown) => error)
      await vi.advanceTimersByTimeAsync(30_000)

      const outcome = await result
      if (route === 'jwks') expect(outcome).toBeInstanceOf(Error)
      else expect(outcome).toMatchObject({ status: 503 })
      expect(console.warn).toHaveBeenLastCalledWith('artifactshare_auth_hang', {
        route,
        initReady,
      })
    },
  )
})

test('a handler failure reaches the caller', async () => {
  const auth = await loadAuth(() => Promise.reject(new Error('sign-in failed')))

  await expect(auth.handleAuthRequest(request())).rejects.toThrow(
    'sign-in failed',
  )
  expect(console.warn).not.toHaveBeenCalled()
})

test('swallows a failure that arrives after the caller got its answer', async () => {
  const unhandled = vi.fn()
  process.on('unhandledRejection', unhandled)
  try {
    let fail: (error: Error) => void = () => {}
    const auth = await loadAuth(
      () =>
        new Promise((_resolve, reject) => {
          fail = reject
        }),
    )
    const response = auth.handleAuthRequest(request())
    await vi.advanceTimersByTimeAsync(30_000)
    await expect(response).resolves.toMatchObject({ status: 503 })

    vi.useRealTimers()
    fail(new Error('late failure'))
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(unhandled).not.toHaveBeenCalled()
  } finally {
    process.off('unhandledRejection', unhandled)
  }
})
