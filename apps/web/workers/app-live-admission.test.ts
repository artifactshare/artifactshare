import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeAll, expect, test, vi } from 'vitest'
import { startWorkerDatabase } from '../app/test/worker-runtime'

vi.mock('cloudflare:workers', async () =>
  (await import('../app/test/worker-runtime')).workerRuntimeModule(),
)

const requestHandlerMock = vi.hoisted(() =>
  vi.fn((_request: Request) => new Response('app')),
)

vi.mock('react-router', () => ({
  createContext: (defaultValue: unknown) => ({ defaultValue }),
  createRequestHandler: () => requestHandlerMock,
  RouterContextProvider: class {
    set() {}
  },
}))

const app = (await import('./app')).default
const { createAuth } = await import('../app/services/auth/auth.server')
const { createDb } = await import('../app/services/db.server')

const CREATED_AT = '2026-05-26T00:00:00.000Z'

// better-auth caches its instance, and with it its database handle, for the
// life of an isolate. One database per file matches that, so every case brings
// its own workspace, viewer and artifact instead of resetting the schema.
let sqlite: DatabaseSync
let caseNumber = 0

beforeAll(() => {
  sqlite = startWorkerDatabase()
})

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  requestHandlerMock.mockClear()
  requestHandlerMock.mockImplementation(() => new Response('app'))
})

function run(sql: string, ...params: Array<string | number | null>) {
  sqlite.prepare(sql).run(...params)
}

type Viewer = {
  userId: string
  email: string
  workspaceId: string
  shareableId: string
  cookie: string
  /**
   * The same session without better-auth's signed session payload, which is
   * how a browser arrives once that cache cookie's five minutes are up: the
   * session is then read from the database on every request.
   */
  uncachedCookie: string
}

/** A signed-in viewer who owns one published artifact, as the product writes them. */
async function viewer({
  name = 'Owner',
  email,
  userId,
  image = null,
  published = true,
  visibility = 'workspace',
  signIn = true,
}: {
  name?: string | null
  email?: string
  userId?: string
  image?: string | null
  published?: boolean
  visibility?: string
  signIn?: boolean
} = {}): Promise<Viewer> {
  caseNumber += 1
  const id = userId ?? `user-${caseNumber}`
  const address = email ?? `viewer-${caseNumber}@example.com`
  const workspaceId = `ws-${caseNumber}`
  const shareableId = `a${String(caseNumber).padStart(9, '0')}`
  run(
    `INSERT INTO workspaces (id, name, created_at, plan) VALUES (?, 'Example', ?, 'free')`,
    workspaceId,
    CREATED_AT,
  )
  run(
    `INSERT INTO users (id, email, email_verified, name, image, workspace_id, created_at, updated_at)
     VALUES (?, ?, 1, ?, ?, ?, ?, ?)`,
    id,
    address,
    name,
    image,
    workspaceId,
    CREATED_AT,
    CREATED_AT,
  )
  run(
    `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
     VALUES (?, ?, 'member', 'active', ?, ?)`,
    workspaceId,
    id,
    CREATED_AT,
    CREATED_AT,
  )
  run(
    `INSERT INTO artifact_containers
       (id, workspace_id, kind, owner_user_id, created_by_id, name, base_visibility, created_at, updated_at)
     VALUES (?, ?, 'inbox', ?, ?, 'Inbox', 'workspace', ?, ?)`,
    `inbox-${id}`,
    workspaceId,
    id,
    id,
    CREATED_AT,
    CREATED_AT,
  )
  run(
    `INSERT INTO shareables
       (id, workspace_id, owner_user_id, container_id, name, artifact_kind, visibility, created_at, updated_at)
     VALUES (?, ?, ?, ?, 'Artifact', 'markdown_page', ?, ?, ?)`,
    shareableId,
    workspaceId,
    id,
    `inbox-${id}`,
    visibility,
    CREATED_AT,
    CREATED_AT,
  )
  if (published) {
    run(
      `INSERT INTO versions
         (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key,
          size_bytes, sha256, created_by_id, created_at, published_at)
       VALUES (?, ?, 'markdown_page', 'published', '/index.md', ?, 12, 'sha', ?, ?, ?)`,
      `v-${shareableId}`,
      shareableId,
      `r2-${shareableId}`,
      id,
      CREATED_AT,
      CREATED_AT,
    )
    run(
      'UPDATE shareables SET current_version_id = ? WHERE id = ?',
      `v-${shareableId}`,
      shareableId,
    )
  }
  const cookie = signIn ? await signInCookie(address) : 'theme=dark'
  return {
    userId: id,
    email: address,
    workspaceId,
    shareableId,
    cookie,
    uncachedCookie: cookie
      .split('; ')
      .filter((part) => !part.includes('session_data'))
      .join('; '),
  }
}

/** The session cookie the real email-code sign-in hands a browser. */
async function signInCookie(email: string): Promise<string> {
  const db = createDb()
  const now = new Date().toISOString()
  try {
    await db
      .insertInto('verifications')
      .values({
        id: crypto.randomUUID(),
        identifier: `sign-in-otp-${email}`,
        value: '123456:0',
        expires_at: new Date(Date.now() + 600_000).toISOString(),
        created_at: now,
        updated_at: now,
      })
      .execute()
  } finally {
    await db.destroy()
  }
  const response = await createAuth().handler(
    new Request('https://artifactshare.com/api/auth/sign-in/email-otp', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ email, otp: '123456' }),
    }),
  )
  expect(response.status, await response.clone().text()).toBe(200)
  return response.headers
    .getSetCookie()
    .map((value) => value.split(';')[0])
    .join('; ')
}

function liveEnv(
  room: object,
  extra: Record<string, unknown> = {},
): Cloudflare.Env {
  return {
    APP_ENV: 'production',
    BETTER_AUTH_URL: 'https://artifactshare.com',
    FLAGS: { getBooleanValue: async () => false },
    ARTIFACT_LIVE: { getByName: () => room },
    ...extra,
  } as unknown as Cloudflare.Env
}

function executionContext() {
  return { waitUntil: vi.fn() } as unknown as ExecutionContext
}

function appRequest(url: string, headers: Record<string, string> = {}) {
  return new Request(url, { headers }) as Request<
    unknown,
    IncomingRequestCfProperties<unknown>
  >
}

function upgradeRequest(url: string, headers: Record<string, string> = {}) {
  return appRequest(url, { upgrade: 'websocket', ...headers })
}

function liveUrl(shareableId: string) {
  return `https://artifactshare.com/api/shareables/${shareableId}/live`
}

test('refuses a live path that is not a websocket upgrade', async () => {
  const owner = await viewer()
  const roomFetch = vi.fn(async () => new Response('live'))

  const response = await app.fetch(
    appRequest(liveUrl(owner.shareableId), { cookie: owner.cookie }),
    liveEnv({ fetch: roomFetch }),
    executionContext(),
  )

  expect(response.status).toBe(404)
  expect(roomFetch).not.toHaveBeenCalled()
})

test('answers 503, not a missing room, when the session cannot be read', async () => {
  const owner = await viewer()
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const roomFetch = vi.fn(async () => new Response('live'))
  run('ALTER TABLE sessions RENAME TO sessions_away')
  try {
    const response = await app.fetch(
      upgradeRequest(liveUrl(owner.shareableId), {
        cookie: owner.uncachedCookie,
      }),
      liveEnv({ fetch: roomFetch }),
      executionContext(),
    )

    expect(response.status).toBe(503)
    expect(roomFetch).not.toHaveBeenCalled()
  } finally {
    run('ALTER TABLE sessions_away RENAME TO sessions')
  }
})

test('proxies an authorized upgrade with server-derived presence only', async () => {
  const owner = await viewer({ image: 'https://example.com/avatar.png' })
  const roomFetch = vi.fn(async (_request: Request) => new Response('live'))
  const getByName = vi.fn(() => ({ fetch: roomFetch }))

  const response = await app.fetch(
    upgradeRequest(
      `${liveUrl(owner.shareableId)}?user_id=forged&name=Forged&authorization_deadline_ms=9999999999999&extra=value`,
      {
        cookie: owner.cookie,
        'x-user-id': 'forged-header-user',
        'x-authorization-deadline-ms': '9999999999999',
      },
    ),
    liveEnv({}, { ARTIFACT_LIVE: { getByName } }),
    executionContext(),
  )

  expect(response.status).toBe(200)
  expect(getByName).toHaveBeenCalledWith(owner.shareableId)
  const proxied = roomFetch.mock.calls[0]?.[0]
  if (!proxied) throw new Error('expected proxied request')
  const url = new URL(proxied.url)
  expect(url.searchParams.get('shareable_id')).toBe(owner.shareableId)
  expect(
    sqlite
      .prepare('SELECT user_id FROM sessions WHERE id = ?')
      .get(url.searchParams.get('session_id')),
  ).toEqual({ user_id: owner.userId })
  expect(url.searchParams.get('user_id')).toBe(owner.userId)
  expect(url.searchParams.get('name')).toBe('Owner')
  expect(url.searchParams.get('initial')).toBe('O')
  expect(url.searchParams.get('image')).toBe('https://example.com/avatar.png')
  expect(
    Number(url.searchParams.get('authorization_deadline_ms')),
  ).toBeLessThanOrEqual(Date.now() + 60_000)
  expect(url.searchParams.has('extra')).toBe(false)
})

test.each([429, 503, 'exception'] as const)(
  'passes a room overload or setup failure through as %s',
  async (status) => {
    const owner = await viewer()
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const expectedStatus = status === 'exception' ? 503 : status
    const roomFetch = vi.fn(async () => {
      if (status === 'exception') throw new Error('room unavailable')
      return new Response('Live connection unavailable', {
        status: expectedStatus,
        headers: { 'Cache-Control': 'private, no-store' },
      })
    })

    const response = await app.fetch(
      upgradeRequest(liveUrl(owner.shareableId), { cookie: owner.cookie }),
      liveEnv({ fetch: roomFetch }),
      executionContext(),
    )

    expect(response.status).toBe(expectedStatus)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(await response.text()).toBe('Live connection unavailable')
    expect(error.mock.calls).toEqual(
      status === 'exception' ? [['artifact_live_admission_failed']] : [],
    )
  },
)

// better-auth refreshes any session with under a day left and serves a signed
// payload from the cache cookie, so a live session always has far more than a
// minute of life: the minute cap is what bounds a live admission in practice.
test('caps a live admission a minute out and refuses an expired session', async () => {
  const live = await viewer()
  const roomFetch = vi.fn(async (_request: Request) => new Response('live'))

  const admitted = await app.fetch(
    upgradeRequest(liveUrl(live.shareableId), { cookie: live.uncachedCookie }),
    liveEnv({ fetch: roomFetch }),
    executionContext(),
  )

  expect(admitted.status).toBe(200)
  const deadline = Number(
    new URL(roomFetch.mock.calls[0]![0].url).searchParams.get(
      'authorization_deadline_ms',
    ),
  )
  expect(deadline).toBeGreaterThan(Date.now() + 55_000)
  expect(deadline).toBeLessThanOrEqual(Date.now() + 60_000)
  const sessionExpiry = (
    sqlite
      .prepare('SELECT expires_at FROM sessions WHERE user_id = ?')
      .get(live.userId) as { expires_at: string }
  ).expires_at
  expect(deadline).toBeLessThanOrEqual(Date.parse(sessionExpiry))

  const expired = await viewer()
  run(
    'UPDATE sessions SET expires_at = ? WHERE user_id = ?',
    new Date(Date.now() - 1).toISOString(),
    expired.userId,
  )
  roomFetch.mockClear()

  const refused = await app.fetch(
    upgradeRequest(liveUrl(expired.shareableId), {
      cookie: expired.uncachedCookie,
    }),
    liveEnv({ fetch: roomFetch }),
    executionContext(),
  )

  expect(refused.status).toBe(404)
  expect(roomFetch).not.toHaveBeenCalled()
})

test.each([
  ['an id of blanks', { userId: ' '.repeat(2) }, 404],
  ['an id past 320 characters', { userId: 'u'.repeat(321) }, 404],
  ['a blank name', { name: ' '.repeat(2) }, 200],
  ['a name past 120 characters', { name: 'n'.repeat(121) }, 200],
  [
    'a name and an address both past their bounds',
    { name: 'n'.repeat(121), email: `${'e'.repeat(321)}@x.test` },
    404,
  ],
])('bounds server-derived presence: %s', async (_label, identity, expected) => {
  const owner = await viewer(identity)
  const roomFetch = vi.fn(async (_request: Request) => new Response('live'))

  const response = await app.fetch(
    upgradeRequest(liveUrl(owner.shareableId), { cookie: owner.cookie }),
    liveEnv({ fetch: roomFetch }),
    executionContext(),
  )

  expect(response.status).toBe(expected)
  if (expected !== 200) {
    expect(roomFetch).not.toHaveBeenCalled()
    return
  }
  const url = new URL(roomFetch.mock.calls[0]![0].url)
  expect(url.searchParams.get('name')).toBe(owner.email)
  expect(url.searchParams.get('initial')).toBe(owner.email[0]!.toUpperCase())
})

test('ignores a stale operator workspace cookie and the legacy operator env', async () => {
  const owner = await viewer({ email: 'former-operator@example.com' })
  const roomFetch = vi.fn(async (_request: Request) => new Response('live'))

  const response = await app.fetch(
    upgradeRequest(liveUrl(owner.shareableId), {
      cookie: `${owner.cookie}; __operator_ws=other-workspace`,
    }),
    liveEnv(
      { fetch: roomFetch },
      // A setting the runtime no longer reads; a live upgrade must not revive it.
      { OPERATOR_EMAILS: 'former-operator@example.com' },
    ),
    executionContext(),
  )

  expect(response.status).toBe(200)
  expect(
    new URL(roomFetch.mock.calls[0]![0].url).searchParams.get('user_id'),
  ).toBe(owner.userId)
})

test.each(['anonymous', 'unpublished', 'private', 'absent'] as const)(
  'hides an artifact the viewer cannot open: %s',
  async (scenario) => {
    const owner = await viewer({
      signIn: scenario !== 'anonymous',
      published: scenario !== 'unpublished',
      visibility: scenario === 'private' ? 'private' : 'workspace',
    })
    if (scenario === 'private') {
      run(
        `INSERT INTO users (id, email, email_verified, name, workspace_id, created_at, updated_at)
         VALUES (?, ?, 1, 'Author', ?, ?, ?)`,
        `author-${owner.userId}`,
        `author-${owner.email}`,
        owner.workspaceId,
        CREATED_AT,
        CREATED_AT,
      )
      run(
        'UPDATE shareables SET owner_user_id = ? WHERE id = ?',
        `author-${owner.userId}`,
        owner.shareableId,
      )
    }
    const shareableId = scenario === 'absent' ? 'zzzzzzzzzz' : owner.shareableId
    const getByName = vi.fn()

    const response = await app.fetch(
      upgradeRequest(liveUrl(shareableId), { cookie: owner.cookie }),
      liveEnv({}, { ARTIFACT_LIVE: { getByName } }),
      executionContext(),
    )

    expect(response.status).toBe(404)
    expect(getByName).not.toHaveBeenCalled()
  },
)

test('a room at capacity refuses live attempts without spending the HTTP viewer budget', async () => {
  vi.stubGlobal('WebSocket', { OPEN: 1, CLOSING: 2, CLOSED: 3 })
  vi.stubGlobal('WebSocketRequestResponsePair', class {})
  const owner = await viewer()
  // The room's admission budget refills with elapsed time; hold the clock so
  // the three refused attempts spend an exact number of tokens.
  const now = Date.now()
  vi.spyOn(Date, 'now').mockReturnValue(now)
  const { ArtifactLiveRoom } = await import('./artifact-live-room')
  const retained = Array.from({ length: 8 }, () => ({
    readyState: 1,
    deserializeAttachment: () => ({
      version: 2,
      shareableId: owner.shareableId,
      sessionId: 'session',
      presence: { id: owner.userId, name: 'Owner', initial: 'O', image: null },
      authorizationDeadlineMs: now + 60_000,
    }),
    send: vi.fn(),
    close: vi.fn(),
  }))
  const data = new Map<string, unknown>()
  let alarm: number | null = null
  let initialized = Promise.resolve()
  const room = new ArtifactLiveRoom(
    {
      setWebSocketAutoResponse: vi.fn(),
      getWebSockets: () => retained,
      blockConcurrencyWhile: (callback: () => Promise<void>) => {
        initialized = callback()
        return initialized
      },
      storage: {
        get: async (key: string) => data.get(key),
        put: async (key: string, value: unknown) => {
          data.set(key, structuredClone(value))
        },
        getAlarm: async () => alarm,
        setAlarm: async (deadline: number) => {
          alarm = deadline
        },
        deleteAlarm: async () => {
          alarm = null
        },
      },
    } as unknown as DurableObjectState,
    {} as Cloudflare.Env,
  )
  await initialized
  // One HTTP view is available; live attempts must not spend it.
  const limit = vi
    .fn()
    .mockResolvedValueOnce({ success: true })
    .mockResolvedValue({ success: false })
  const env = liveEnv(room, { VIEWER_RATELIMIT: { limit } })
  const headers = { 'cf-connecting-ip': '203.0.113.10', cookie: owner.cookie }

  for (let attempt = 0; attempt < 3; attempt++) {
    const response = await app.fetch(
      upgradeRequest(liveUrl(owner.shareableId), headers),
      env,
      executionContext(),
    )
    expect(response.status).toBe(429)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
  }
  expect(data.get('admission-budget')).toMatchObject({ tokens: 509 })
  expect(limit).not.toHaveBeenCalled()
  expect(
    retained.every(
      (ws) =>
        ws.close.mock.calls.length === 0 && ws.send.mock.calls.length === 0,
    ),
  ).toBe(true)

  const viewUrl = `https://artifactshare.com/a/${owner.shareableId}`
  expect(
    (await app.fetch(appRequest(viewUrl, headers), env, executionContext()))
      .status,
  ).toBe(200)
  expect(limit).toHaveBeenCalledTimes(1)
  expect(
    (await app.fetch(appRequest(viewUrl, headers), env, executionContext()))
      .status,
  ).toBe(429)
  expect(limit).toHaveBeenCalledTimes(2)
})
