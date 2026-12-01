import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { workerEnv } from '../app/test/typed-fakes/worker-env'
import {
  seedShareable,
  seedWorkspaceMember,
  startWorkerDatabase,
} from '../app/test/worker-runtime'

const getBrowserSessionContextMock = vi.hoisted(() => vi.fn())
const loadCommentAccessMock = vi.hoisted(() => vi.fn())
const requestHandlerMock = vi.hoisted(() =>
  vi.fn((_request: Request) => new Response('app')),
)
const routerContextSetMock = vi.hoisted(() => vi.fn())

vi.mock('cloudflare:workers', async () =>
  (await import('../app/test/worker-runtime')).workerRuntimeModule(),
)

// The React Router request handler is the application behind this entry. Its
// server build is a Vite virtual module, so the suite stands in for it and
// asserts on the request the entry hands over.
vi.mock('react-router', () => ({
  createContext: (defaultValue: unknown) => ({ defaultValue }),
  createRequestHandler: () => requestHandlerMock,
  RouterContextProvider: class {
    set(...args: unknown[]) {
      routerContextSetMock(...args)
    }
  },
}))

const anchorAuthInitMock = vi.hoisted(() => vi.fn())

vi.mock('../app/services/auth/auth.server', () => ({
  anchorAuthInit: anchorAuthInitMock,
  getBrowserSessionContext: getBrowserSessionContextMock,
}))

vi.mock('../app/services/comment/comment-access.server', () => ({
  loadCommentAccess: loadCommentAccessMock,
}))

import app from './app'
import { discoverRoutes } from '../app/routes'
import { createApiToken } from '../app/services/api-tokens.server'
import { createDb } from '../app/services/db.server'

let sqlite: DatabaseSync

beforeEach(() => {
  sqlite = startWorkerDatabase()
  getBrowserSessionContextMock.mockReset()
  loadCommentAccessMock.mockReset()
  requestHandlerMock.mockClear()
  anchorAuthInitMock.mockClear()
  routerContextSetMock.mockReset()
  requestHandlerMock.mockImplementation(
    (_request: Request) => new Response('app'),
  )
})

afterEach(() => {
  vi.restoreAllMocks()
  sqlite.close()
})

function deceptionSignals() {
  return sqlite
    .prepare(
      `SELECT actor_kind, actor_id, workspace_id, auth_route, client_kind
       FROM security_deception_signals`,
    )
    .all()
}

describe('app worker link-domain routing', () => {
  test.each(['usercontent', 'refuse', 'unknown', undefined])(
    'reports only the effective delivery stage without caching: %s',
    async (stage) => {
      const response = await app.fetch(
        workerRequest(
          'https://artifactshare.com/__artifactshare_delivery_stage',
        ),
        {
          ...productionEnv({ maintenance: false }),
          ...(stage === undefined ? {} : { ARTIFACT_DELIVERY_STAGE: stage }),
        },
        executionContext(),
      )
      expect(response.status).toBe(200)
      expect(await response.text()).toBe(
        stage === 'usercontent' ? 'usercontent' : 'refuse',
      )
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(requestHandlerMock).not.toHaveBeenCalled()
      expect(anchorAuthInitMock).not.toHaveBeenCalled()
    },
  )

  test('refuses legacy versioned content hosts before app routing', async () => {
    const response = await app.fetch(
      workerRequest(
        'https://abc123def4--v-7631.artifactshare.link/index.html?t=token',
      ),
      productionEnv({ maintenance: false }),
      executionContext(),
    )

    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    await expect(response.text()).resolves.toBe('Not found')
    expect(requestHandlerMock).not.toHaveBeenCalled()
  })

  test.each(['artifactshare.link', 'www.artifactshare.link'])(
    'redirects the %s apex to the app landing page',
    async (hostname) => {
      const response = await app.fetch(
        workerRequest(`https://${hostname}/anything?ignored=1`),
        productionEnv({ maintenance: false }),
        executionContext(),
      )

      expect(response.status).toBe(301)
      expect(response.headers.get('location')).toBe(
        'https://artifactshare.com/',
      )
      expect(requestHandlerMock).not.toHaveBeenCalled()
    },
  )

  test('rejects an unrecognized link-domain host before session handling', async () => {
    const response = await app.fetch(
      workerRequest('https://login.artifactshare.link/sign-in', {
        headers: { cookie: 'better-auth.session_token=secret' },
      }),
      productionEnv({ maintenance: false }),
      executionContext(),
    )

    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(anchorAuthInitMock).not.toHaveBeenCalled()
    expect(requestHandlerMock).not.toHaveBeenCalled()
  })

  test.each(['/', '/_.data'])(
    'preserves viewer path %s and strips credentials, version, and timezone',
    async (pathname) => {
      const response = await app.fetch(
        workerRequest(
          `https://abc123def4.artifactshare.link${pathname}?version=old&theme=dark&tag=one&tag=two&version=older`,
          {
            headers: {
              authorization: 'Bearer secret',
              cookie:
                '__as_viewer=anonymous; __as_analytics_consent=granted; __as_theme=dark; __as_tz=Asia%2FTokyo; theme=dark; better-auth.session_token=secret',
            },
          },
        ),
        productionEnv({ maintenance: false }),
        executionContext(),
      )

      expect(response.status).toBe(200)
      const forwarded = requestHandlerMock.mock.calls.at(-1)?.[0]
      expect(new URL(forwarded!.url).pathname).toBe(pathname)
      expect(new URL(forwarded!.url).search).toBe('?theme=dark&tag=one&tag=two')
      expect(forwarded?.headers.get('cookie')).toBe(
        '__as_viewer=anonymous; __as_analytics_consent=granted',
      )
      expect(forwarded?.headers.has('authorization')).toBe(false)
      expect(routerContextSetMock).toHaveBeenCalledWith(expect.anything(), {
        shareableId: 'abc123def4',
      })
    },
  )

  test('does not forward a timezone-only cookie to the application', async () => {
    const response = await app.fetch(
      workerRequest('https://abc123def4.artifactshare.link/', {
        headers: { cookie: '__as_tz=Asia%2FTokyo' },
      }),
      productionEnv({ maintenance: false }),
      executionContext(),
    )

    expect(response.status).toBe(200)
    const forwarded = requestHandlerMock.mock.calls.at(-1)?.[0]
    expect(forwarded?.headers.has('cookie')).toBe(false)
  })

  test.each([
    ['GET', 'abc123def4', 200],
    ['HEAD', 'abc123def4', 200],
    ['GET', 'link123abc', 404],
    ['POST', 'abc123def4', 404],
    ['DELETE', 'abc123def4', 404],
  ])(
    'current-version %s for %s returns %s on a link host',
    async (method, id, status) => {
      const response = await app.fetch(
        workerRequest(
          `https://abc123def4.artifactshare.link/api/shareables/${id}/current-version`,
          {
            method,
            headers: {
              cookie: 'better-auth.session_token=session',
              authorization: 'Bearer token',
            },
          },
        ),
        productionEnv({ maintenance: false }),
        executionContext(),
      )
      expect(response.status).toBe(status)
      if (status === 200) {
        const forwarded = requestHandlerMock.mock.calls.at(-1)![0]!
        expect(new URL(forwarded.url).pathname).toBe(
          `/api/shareables/${id}/current-version`,
        )
        expect(forwarded.method).toBe(method)
        expect(forwarded.headers.has('cookie')).toBe(false)
        expect(forwarded.headers.has('authorization')).toBe(false)
      } else {
        expect(requestHandlerMock).not.toHaveBeenCalled()
      }
    },
  )

  test.each([
    ['abc123def4', 'GET', 200],
    ['abc123def4', 'HEAD', 200],
    ['abc123def4', 'POST', 404],
    ['other12345', 'GET', 404],
    ['%61bc123def4', 'GET', 404],
  ])('body path %s %s stays artifact-bound', async (id, method, status) => {
    const response = await app.fetch(
      workerRequest(
        `https://abc123def4.artifactshare.link/a/${id}/body?version=v1`,
        {
          method,
          headers: { Cookie: 'session=secret', Authorization: 'Bearer secret' },
        },
      ),
      productionEnv({ maintenance: false }),
      executionContext(),
    )
    expect(response.status).toBe(status)
    if (status === 200) {
      const forwarded = requestHandlerMock.mock.calls.at(-1)![0]!
      expect(new URL(forwarded.url).searchParams.get('version')).toBe('v1')
      expect(forwarded.headers.has('cookie')).toBe(false)
      expect(forwarded.headers.has('authorization')).toBe(false)
    } else expect(requestHandlerMock).not.toHaveBeenCalled()
  })

  test('forwards the viewer-only data paths the anonymous page needs', async () => {
    for (const path of [
      '/api/shareables/abc123def4/versions?version=1',
      '/a/abc123def4.data',
      '/__manifest?paths=%2Fa%2Fabc123def4&version=1',
    ]) {
      requestHandlerMock.mockClear()
      const response = await app.fetch(
        workerRequest(`https://abc123def4.artifactshare.link${path}`),
        productionEnv({ maintenance: false }),
        executionContext(),
      )
      expect(response.status).toBe(200)
      const forwarded = requestHandlerMock.mock.calls.at(-1)?.[0]
      expect(new URL(forwarded!.url).pathname).toBe(path.split('?')[0])
      if (path.includes('version=1')) {
        expect(new URL(forwarded!.url).searchParams.get('version')).toBe('1')
      }
    }
  })

  test('allows both analytics consent action forms without leaving the viewer host', async () => {
    for (const path of [
      '/set-analytics-consent',
      '/set-analytics-consent.data',
    ]) {
      requestHandlerMock.mockClear()
      const response = await app.fetch(
        workerRequest(`https://abc123def4.artifactshare.link${path}`, {
          method: 'POST',
          body: new URLSearchParams({ consent: 'granted' }),
        }),
        productionEnv({ maintenance: false }),
        executionContext(),
      )

      expect(response.status).toBe(200)
      const forwarded = requestHandlerMock.mock.calls.at(-1)?.[0]
      expect(forwarded?.method).toBe('POST')
      expect(forwarded?.url).toBe(
        `https://abc123def4.artifactshare.link${path}`,
      )
    }

    requestHandlerMock.mockClear()
    const getResponse = await app.fetch(
      workerRequest(
        'https://abc123def4.artifactshare.link/set-analytics-consent',
      ),
      productionEnv({ maintenance: false }),
      executionContext(),
    )
    expect(getResponse.status).toBe(404)
    expect(requestHandlerMock).not.toHaveBeenCalled()
  })

  test('allows only the matching report action and its data route', async () => {
    for (const path of [
      '/api/shareables/abc123def4/report',
      '/api/shareables/abc123def4/report.data',
    ]) {
      requestHandlerMock.mockClear()
      const response = await app.fetch(
        workerRequest(`https://abc123def4.artifactshare.link${path}`, {
          method: 'POST',
          body: JSON.stringify({ reason: 'phishing' }),
          headers: { 'content-type': 'application/json' },
        }),
        productionEnv({ maintenance: false }),
        executionContext(),
      )
      expect(response.status).toBe(200)
      expect(requestHandlerMock).toHaveBeenCalledTimes(1)
    }

    requestHandlerMock.mockClear()
    const rejected = await app.fetch(
      workerRequest(
        'https://abc123def4.artifactshare.link/api/shareables/other12345/report',
        { method: 'POST' },
      ),
      productionEnv({ maintenance: false }),
      executionContext(),
    )
    expect(rejected.status).toBe(404)
    expect(requestHandlerMock).not.toHaveBeenCalled()
  })

  test('validates viewer manifest paths against the host ID', async () => {
    const accepted = await app.fetch(
      workerRequest(
        'https://abc123def4.artifactshare.link/__manifest?paths=%2F%2C%2Fa%2C%2Fa%2Fabc123def4%2C%2Fapi%2Fshareables%2Fabc123def4%2Freport%2C%2Fset-analytics-consent',
      ),
      productionEnv({ maintenance: false }),
      executionContext(),
    )
    expect(accepted.status).toBe(200)
    expect(requestHandlerMock).toHaveBeenCalledTimes(1)

    requestHandlerMock.mockClear()
    const rejected = await app.fetch(
      workerRequest(
        'https://abc123def4.artifactshare.link/__manifest?paths=%2Fa%2Fother12345',
      ),
      productionEnv({ maintenance: false }),
      executionContext(),
    )
    expect(rejected.status).toBe(404)
    expect(rejected.headers.get('cache-control')).toBe('private, no-store')
    expect(requestHandlerMock).not.toHaveBeenCalled()
  })

  test.each([
    '/settings',
    '/settings.data',
    '/_root.data',
    '/other/_.data',
    '/a/other12345.data',
  ])(
    'returns a private no-store 404 for disallowed viewer path %s',
    async (path) => {
      const response = await app.fetch(
        workerRequest(`https://abc123def4.artifactshare.link${path}`),
        productionEnv({ maintenance: false }),
        executionContext(),
      )

      expect(response.status).toBe(404)
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      expect(requestHandlerMock).not.toHaveBeenCalled()
    },
  )

  test('rejects allowed route shapes when the path ID differs', async () => {
    const response = await app.fetch(
      workerRequest(
        'https://abc123def4.artifactshare.link/api/shareables/other12345/sandbox-token',
      ),
      productionEnv({ maintenance: false }),
      executionContext(),
    )

    expect(response.status).toBe(404)
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(requestHandlerMock).not.toHaveBeenCalled()
  })

  test('marks every viewer-host response noindex for crawlers', async () => {
    for (const path of ['/', '/a/abc123def4/og-image', '/a/abc123def4.data']) {
      requestHandlerMock.mockClear()
      const response = await app.fetch(
        workerRequest(`https://abc123def4.artifactshare.link${path}`),
        productionEnv({ maintenance: false }),
        executionContext(),
      )
      expect(response.status).toBe(200)
      expect(response.headers.get('x-robots-tag')).toBe('noindex, nofollow')
    }
  })

  test('serves a crawlable robots response without entering the app', async () => {
    const response = await app.fetch(
      workerRequest('https://abc123def4.artifactshare.link/robots.txt'),
      productionEnv({ maintenance: false }),
      executionContext(),
    )

    expect(response.status).toBe(200)
    await expect(response.text()).resolves.toBe(
      'User-agent: GPTBot\nDisallow: /\n\nUser-agent: *\nAllow: /\n',
    )
    expect(response.headers.get('cache-control')).toBe('private, no-store')
    expect(requestHandlerMock).not.toHaveBeenCalled()
  })
})

describe('app worker viewer rate limit', () => {
  test.each([
    '/a/share123',
    '/a/share123/og-image',
    '/api/shareables/abc123def4/current-version',
    '/api/shareables/abc123def4/current-version/_.data',
    '/API/Shareables/abc123def4/CURRENT-VERSION/_.data',
    '/api/shareables/abc123def4/current-version///_.data',
    '/API/Shareables/abc123def4/CURRENT-VERSION',
    '/api/shareables/abc123def4/current-version///',
    '/api/shareables/abc123def4/current-version.data',
    '/api/shareables/abc123def4/current-version/.data',
    '/api/shareables/abc123def4/current-version//.data',
    '/api/shareables/abc123def4/Current-Version',
    '/api/shareables/abc123def4/current-version/',
    '/api//shareables//abc123def4//%63urrent-version//.data',
    '/API/Shareables/abc123def4/CURRENT-VERSION.data',
  ])('rejects %s before the application handler', async (pathname) => {
    const limit = vi.fn().mockResolvedValue({ success: false })
    const response = await app.fetch(
      workerRequest(`https://artifactshare.com${pathname}`, {
        headers: { 'cf-connecting-ip': '203.0.113.10' },
      }),
      {
        ...productionEnv({ maintenance: false }),
        VIEWER_RATELIMIT: { limit },
      } as unknown as Cloudflare.Env,
      executionContext(),
    )

    expect(response.status).toBe(429)
    expect(requestHandlerMock).not.toHaveBeenCalled()
    expect(limit).toHaveBeenCalledWith({ key: '203.0.113.10' })
  })

  test.each(['/', '/_.data', '/api/shareables/abc123def4/current-version'])(
    'rate limits the per-ID viewer path %s',
    async (path) => {
      const limit = vi.fn().mockResolvedValue({ success: false })
      const response = await app.fetch(
        workerRequest(`https://abc123def4.artifactshare.link${path}`, {
          headers: { 'cf-connecting-ip': '203.0.113.11' },
        }),
        {
          ...productionEnv({ maintenance: false }),
          VIEWER_RATELIMIT: { limit },
        } as unknown as Cloudflare.Env,
        executionContext(),
      )

      expect(response.status).toBe(429)
      expect(requestHandlerMock).not.toHaveBeenCalled()
      expect(limit).toHaveBeenCalledWith({ key: '203.0.113.11' })
    },
  )

  test('rate limits link-domain report actions before the application handler', async () => {
    const limit = vi.fn().mockResolvedValue({ success: false })
    const response = await app.fetch(
      workerRequest(
        'https://abc123def4.artifactshare.link/api/shareables/abc123def4/report',
        {
          method: 'POST',
          headers: { 'cf-connecting-ip': '203.0.113.12' },
        },
      ),
      {
        ...productionEnv({ maintenance: false }),
        VIEWER_RATELIMIT: { limit },
      } as unknown as Cloudflare.Env,
      executionContext(),
    )

    expect(response.status).toBe(429)
    expect(requestHandlerMock).not.toHaveBeenCalled()
    expect(limit).toHaveBeenCalledWith({ key: '203.0.113.12' })
  })
})

describe('app worker D1 backup workflow route', () => {
  test('hides the D1 backup workflow route in production', async () => {
    const response = await app.fetch(
      workerRequest('https://artifactshare.com/__workflows/d1-backup', {
        method: 'POST',
      }),
      productionEnv({ maintenance: false }),
      executionContext(),
    )
    expect(response.status).toBe(404)
  })

  test('creates a D1 backup workflow instance in development', async () => {
    const workflow = {
      create: vi.fn(async () => ({
        id: 'backup-instance-1',
        status: async () => ({ status: 'queued' }),
      })),
    }
    const response = await app.fetch(
      workerRequest('https://localhost:5173/__workflows/d1-backup', {
        method: 'POST',
        body: JSON.stringify({ reason: 'integration-test' }),
      }),
      {
        APP_ENV: 'development',
        INTEGRATION_TEST: 'true',
        D1_BACKUP_WORKFLOW: workflow,
      } as unknown as Cloudflare.Env,
      executionContext(),
    )
    expect(response.status).toBe(202)
    await expect(response.json()).resolves.toMatchObject({
      id: 'backup-instance-1',
      status: { status: 'queued' },
    })
    expect(workflow.create).toHaveBeenCalledWith({
      id: expect.any(String),
      params: { reason: 'integration-test' },
    })
  })
})

describe('app worker development-only routes', () => {
  test('production discovery excludes dev and PoC modules without removing maintenance-public routes', () => {
    const pending = [...discoverRoutes(false)]
    const routeIds: string[] = []
    while (pending.length) {
      const route = pending.pop()
      if (!route) continue
      routeIds.push(route.id)
      pending.push(...(route.children ?? []))
    }

    expect(routeIds).toEqual(
      expect.arrayContaining([
        'routes/_public/($locale)/_home/index',
        'routes/_public/($locale)/connect',
        'routes/_public/($locale)/terms',
        'routes/_public/($locale)/tokushoho',
      ]),
    )
    expect(
      routeIds.filter((id) => /^routes\/(?:dev|(?:api\.)?poc)\./u.test(id)),
    ).toEqual([])
  })

  test('hides integration routes without the test-only flag', async () => {
    const env = {
      APP_ENV: 'development',
      D1_BACKUP_WORKFLOW: { create: vi.fn() },
    } as unknown as Cloudflare.Env
    await expect(
      app.fetch(
        workerRequest('https://localhost/__workflows/d1-backup', {
          method: 'POST',
        }),
        env,
        executionContext(),
      ),
    ).resolves.toMatchObject({ status: 404 })
    await expect(
      app.fetch(
        workerRequest('https://localhost/__integration/outbound'),
        env,
        executionContext(),
      ),
    ).resolves.toMatchObject({ status: 404 })
  })

  test('hides outbound integration route in production', async () => {
    const response = await app.fetch(
      workerRequest('https://artifactshare.com/__integration/outbound'),
      productionEnv({ maintenance: false }),
      executionContext(),
    )
    expect(response.status).toBe(404)
  })
})

describe('app worker lazy-init anchoring', () => {
  test('anchors auth initialization on every request', async () => {
    const ctx = executionContext()
    await app.fetch(
      workerRequest('https://artifactshare.com/some-page'),
      productionEnv({ maintenance: false }),
      ctx,
    )

    expect(anchorAuthInitMock).toHaveBeenCalledWith(ctx)
  })
})

describe('app worker artifact live route', () => {
  test.each([429, 503, 'exception'] as const)(
    'returns private room overload/setup responses for %s',
    async (status) => {
      const error = vi.spyOn(console, 'error').mockImplementation(() => {})
      getBrowserSessionContextMock.mockResolvedValue({
        user: {
          id: 'user-1',
          email: 'owner@example.com',
          name: 'Owner',
          image: null,
        },
        sessionExpiresAtMs: null,
      })
      loadCommentAccessMock.mockResolvedValue({ shareableId: 'abc123def4' })
      const expectedStatus = status === 'exception' ? 503 : status
      const roomResponse = new Response('Live connection unavailable', {
        status: expectedStatus,
        headers: { 'Cache-Control': 'private, no-store' },
      })
      const roomFetch = vi.fn(async () => {
        if (status === 'exception') throw new Error('room unavailable')
        return roomResponse
      })
      const response = await app.fetch(
        workerRequest(
          'https://artifactshare.com/api/shareables/abc123def4/live',
          { headers: { upgrade: 'websocket' } },
        ),
        {
          ...productionEnv({ maintenance: false }),
          ARTIFACT_LIVE: { getByName: () => ({ fetch: roomFetch }) },
        } as unknown as Cloudflare.Env,
        executionContext(),
      )
      expect(response.status).toBe(expectedStatus)
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      expect(await response.text()).toBe('Live connection unavailable')
      if (status === 'exception') {
        expect(error.mock.calls).toEqual([['artifact_live_admission_failed']])
      } else {
        expect(error).not.toHaveBeenCalled()
      }
    },
  )

  test('real room cap rejections preserve the HTTP viewer budget and comment route', async () => {
    const now = 1_800_000_000_000
    vi.spyOn(Date, 'now').mockReturnValue(now)
    vi.stubGlobal('WebSocket', { OPEN: 1, CLOSING: 2, CLOSED: 3 })
    vi.stubGlobal('WebSocketRequestResponsePair', class {})
    try {
      const { ArtifactLiveRoom } = await import('./artifact-live-room')
      const retained = Array.from({ length: 8 }, () => ({
        readyState: 1,
        deserializeAttachment: () => ({
          version: 1,
          presence: { id: 'user-1', name: 'Owner', initial: 'O', image: null },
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
      getBrowserSessionContextMock.mockResolvedValue({
        user: {
          id: 'user-1',
          email: 'owner@example.com',
          name: 'Owner',
          image: null,
        },
        sessionExpiresAtMs: now + 60_000,
      })
      loadCommentAccessMock.mockResolvedValue({ shareableId: 'abc123def4' })
      // One HTTP view is available; live attempts must not spend it.
      const limit = vi
        .fn()
        .mockResolvedValueOnce({ success: true })
        .mockResolvedValue({ success: false })
      const env = {
        ...productionEnv({ maintenance: false }),
        VIEWER_RATELIMIT: { limit },
        ARTIFACT_LIVE: { getByName: () => room },
      } as unknown as Cloudflare.Env
      const headers = { 'cf-connecting-ip': '203.0.113.10' }
      for (let attempt = 0; attempt < 3; attempt++) {
        const response = await app.fetch(
          workerRequest(
            'https://artifactshare.com/api/shareables/abc123def4/live',
            { headers: { ...headers, upgrade: 'websocket' } },
          ),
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
      const view = await app.fetch(
        workerRequest('https://artifactshare.com/a/abc123def4', { headers }),
        env,
        executionContext(),
      )
      expect(view.status).toBe(200)
      expect(limit).toHaveBeenCalledTimes(1)
      const comment = await app.fetch(
        workerRequest(
          'https://artifactshare.com/api/shareables/abc123def4/comments',
          { method: 'POST', headers },
        ),
        env,
        executionContext(),
      )
      expect(comment.status).toBe(200)
      expect(limit).toHaveBeenCalledTimes(1)
      expect(requestHandlerMock).toHaveBeenCalledTimes(2)
      // The HTTP handlers are controlled here; their authorization/mutation
      // behavior is covered by the comments service and route suites.
      const limitedView = await app.fetch(
        workerRequest('https://artifactshare.com/a/abc123def4', { headers }),
        env,
        executionContext(),
      )
      expect(limitedView.status).toBe(429)
      expect(limit).toHaveBeenCalledTimes(2)
    } finally {
      vi.unstubAllGlobals()
    }
  })

  test('authenticates and proxies websocket upgrades to the live room', async () => {
    getBrowserSessionContextMock.mockResolvedValue({
      user: {
        id: 'user-1',
        email: 'owner@example.com',
        name: 'Owner',
        image: 'https://example.com/avatar.png',
      },
      sessionExpiresAtMs: null,
    })
    loadCommentAccessMock.mockResolvedValue({ shareableId: 'abc123def4' })
    const roomFetch = vi.fn(async (_request: Request) => new Response('live'))
    const getByName = vi.fn(() => ({ fetch: roomFetch }))

    const response = await app.fetch(
      workerRequest(
        'https://artifactshare.com/api/shareables/abc123def4/live?user_id=forged&name=Forged&authorization_deadline_ms=9999999999999&extra=value',
        {
          headers: {
            upgrade: 'websocket',
            'x-user-id': 'forged-header-user',
            'x-authorization-deadline-ms': '9999999999999',
          },
        },
      ),
      {
        ...productionEnv({ maintenance: false }),
        ARTIFACT_LIVE: { getByName },
      } as unknown as Cloudflare.Env,
      executionContext(),
    )

    expect(response.status).toBe(200)
    expect(getByName).toHaveBeenCalledWith('abc123def4')
    expect(roomFetch).toHaveBeenCalledOnce()
    const proxiedRequest = roomFetch.mock.calls[0]?.[0]
    if (!proxiedRequest) throw new Error('expected proxied request')
    const proxiedUrl = new URL(proxiedRequest.url)
    expect(proxiedUrl.searchParams.get('user_id')).toBe('user-1')
    expect(proxiedUrl.searchParams.get('name')).toBe('Owner')
    expect(proxiedUrl.searchParams.get('initial')).toBe('O')
    expect(proxiedUrl.searchParams.get('image')).toBe(
      'https://example.com/avatar.png',
    )
    expect(
      Number(proxiedUrl.searchParams.get('authorization_deadline_ms')),
    ).toBeGreaterThan(Date.now() + 59_000)
    expect(proxiedUrl.searchParams.has('extra')).toBe(false)
    expect(proxiedUrl.searchParams.get('user_id')).not.toBe('forged')
  })

  test.each([
    [5_000, 200],
    [4_999, 404],
    [-1, 404],
  ])(
    'bounds admission by usable session expiry with %i ms remaining',
    async (remaining, expectedStatus) => {
      const now = 1_800_000_000_000
      vi.spyOn(Date, 'now').mockReturnValue(now)
      getBrowserSessionContextMock.mockResolvedValue({
        user: {
          id: 'user-1',
          email: 'owner@example.com',
          name: '  Alice  ',
          image: null,
        },
        sessionExpiresAtMs: now + remaining,
      })
      loadCommentAccessMock.mockResolvedValue({ shareableId: 'abc123def4' })
      const roomFetch = vi.fn(async (_request: Request) => new Response('live'))
      const getByName = vi.fn(() => ({ fetch: roomFetch }))

      const response = await app.fetch(
        workerRequest(
          'https://artifactshare.com/api/shareables/abc123def4/live',
          {
            headers: { upgrade: 'websocket' },
          },
        ),
        {
          ...productionEnv({ maintenance: false }),
          ARTIFACT_LIVE: { getByName },
        } as unknown as Cloudflare.Env,
        executionContext(),
      )

      expect(response.status).toBe(expectedStatus)
      if (expectedStatus === 200) {
        const proxied = roomFetch.mock.calls[0]?.[0]
        if (!proxied) throw new Error('expected proxied request')
        const url = new URL(proxied.url)
        expect(url.searchParams.get('authorization_deadline_ms')).toBe(
          String(now + remaining),
        )
        expect(url.searchParams.get('name')).toBe('Alice')
        expect(url.searchParams.get('initial')).toBe('A')
      } else {
        expect(roomFetch).not.toHaveBeenCalled()
      }
    },
  )

  test.each([
    [{ id: ' '.repeat(2), name: 'Alice', email: 'alice@example.com' }, 404],
    [{ id: 'u1', name: ' '.repeat(2), email: '  viewer@example.com  ' }, 200],
    [{ id: 'u1', name: 'n'.repeat(121), email: 'viewer@example.com' }, 200],
    [{ id: 'u1', name: 'n'.repeat(121), email: 'e'.repeat(321) }, 404],
  ])(
    'validates bounded server-derived presence %#',
    async (identity, expectedStatus) => {
      getBrowserSessionContextMock.mockResolvedValue({
        user: { ...identity, image: null },
        sessionExpiresAtMs: null,
      })
      loadCommentAccessMock.mockResolvedValue({ shareableId: 'abc123def4' })
      const roomFetch = vi.fn(async (_request: Request) => new Response('live'))

      const response = await app.fetch(
        workerRequest(
          'https://artifactshare.com/api/shareables/abc123def4/live',
          {
            headers: { upgrade: 'websocket' },
          },
        ),
        {
          ...productionEnv({ maintenance: false }),
          ARTIFACT_LIVE: { getByName: () => ({ fetch: roomFetch }) },
        } as unknown as Cloudflare.Env,
        executionContext(),
      )

      expect(response.status).toBe(expectedStatus)
      if (expectedStatus === 200) {
        const proxied = roomFetch.mock.calls[0]?.[0]
        if (!proxied) throw new Error('expected proxied request')
        const url = new URL(proxied.url)
        expect(url.searchParams.get('name')).toBe('viewer@example.com')
        expect(url.searchParams.get('initial')).toBe('V')
      }
    },
  )

  test('ignores a stale operator workspace cookie for live authorization', async () => {
    const user = {
      id: 'user-1',
      email: 'former-operator@example.com',
      name: 'Former operator',
      image: null,
      workspaceId: 'home-workspace',
    }
    getBrowserSessionContextMock.mockResolvedValue({
      user,
      sessionExpiresAtMs: null,
    })
    loadCommentAccessMock.mockResolvedValue({ shareableId: 'abc123def4' })
    const roomFetch = vi.fn(async (_request: Request) => new Response('live'))
    const getByName = vi.fn(() => ({ fetch: roomFetch }))

    const response = await app.fetch(
      workerRequest(
        'https://artifactshare.com/api/shareables/abc123def4/live',
        {
          headers: {
            upgrade: 'websocket',
            cookie: '__operator_ws=other-workspace',
          },
        },
      ),
      {
        ...productionEnv({ maintenance: false }),
        // Hidden constraint: this legacy env is only here to make the old implementation fail;
        // it must not restore the setting in production/runtime.
        OPERATOR_EMAILS: 'former-operator@example.com',
        ARTIFACT_LIVE: { getByName },
      } as unknown as Cloudflare.Env & { OPERATOR_EMAILS: string },
      executionContext(),
    )

    expect(response.status).toBe(200)
    expect(loadCommentAccessMock).toHaveBeenCalledWith(
      expect.anything(),
      user,
      'abc123def4',
    )
    expect(getByName).toHaveBeenCalledWith('abc123def4')
  })

  test('hides absent or unauthorized artifacts on live upgrades', async () => {
    getBrowserSessionContextMock.mockResolvedValue({
      user: {
        id: 'user-1',
        email: 'owner@example.com',
        name: 'Owner',
        image: null,
      },
      sessionExpiresAtMs: null,
    })
    loadCommentAccessMock.mockResolvedValue(null)
    const getByName = vi.fn()

    const response = await app.fetch(
      workerRequest(
        'https://artifactshare.com/api/shareables/abc123def4/live',
        {
          headers: { upgrade: 'websocket' },
        },
      ),
      {
        ...productionEnv({ maintenance: false }),
        ARTIFACT_LIVE: { getByName },
      } as unknown as Cloudflare.Env,
      executionContext(),
    )

    expect(response.status).toBe(404)
    expect(getByName).not.toHaveBeenCalled()
  })
})

describe('app worker maintenance mode', () => {
  test('returns maintenance JSON for CLI API routes when maintenance is enabled', async () => {
    const response = await app.fetch(
      workerRequest('https://artifactshare.com/api/cli/whoami'),
      productionEnv({ maintenance: true }),
      executionContext(),
    )

    expect(response.status).toBe(503)
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(response.headers.get('cache-control')).toBe('no-store')
    expect(response.headers.get('retry-after')).toBeTruthy()
    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'maintenance',
        message: 'Artifact Share is currently under maintenance.',
      },
    })
  })

  test('returns JSON-RPC maintenance error for MCP when maintenance is enabled', async () => {
    const response = await app.fetch(
      workerRequest('https://artifactshare.com/mcp'),
      productionEnv({ maintenance: true }),
      executionContext(),
    )

    expect(response.status).toBe(503)
    expect(response.headers.get('content-type')).toBe('application/json')
    expect(response.headers.get('retry-after')).toBeTruthy()
    await expect(response.json()).resolves.toEqual({
      jsonrpc: '2.0',
      id: null,
      error: {
        code: -32000,
        message: 'Artifact Share is currently under maintenance.',
        data: {
          code: 'maintenance',
          retry_after_seconds: 300,
        },
      },
    })
  })

  test('blocks artifact live websocket upgrades before the durable object', async () => {
    const getByName = vi.fn()

    const response = await app.fetch(
      workerRequest(
        'https://artifactshare.com/api/shareables/abc123def4/live',
        { headers: { upgrade: 'websocket' } },
      ),
      productionEnv({ maintenance: true, ARTIFACT_LIVE: { getByName } }),
      executionContext(),
    )

    expect(response.status).toBe(503)
    expect(getByName).not.toHaveBeenCalled()
    expect(getBrowserSessionContextMock).not.toHaveBeenCalled()
  })

  test('passes cookie-less public pages through to the app handler', async () => {
    for (const path of ['/', '/connect', '/ja/terms/', '/tokushoho'] as const) {
      const response = await app.fetch(
        workerRequest(`https://artifactshare.com${path}`),
        productionEnv({ maintenance: true }),
        executionContext(),
      )

      expect(response.status).toBe(200)
      await expect(response.text()).resolves.toBe('app')
    }
  })

  test.each(['/', '/_.data'] as const)(
    'blocks link-host viewer path %s during maintenance',
    async (path) => {
      const response = await app.fetch(
        workerRequest(`https://abc123def4.artifactshare.link${path}`),
        productionEnv({ maintenance: true }),
        executionContext(),
      )

      expect(response.status).toBe(503)
      expect(requestHandlerMock).not.toHaveBeenCalled()
    },
  )

  test('strips auth cookies before passing public pages through', async () => {
    const response = await app.fetch(
      workerRequest('https://artifactshare.com/', {
        headers: {
          cookie:
            'theme=dark; __Secure-better-auth.session_token=secure; better-auth.session_token=secret; better-auth.session_data=cache; __Secure-better-auth.session_data.0=chunk-a; __Secure-better-auth.session_data.1=chunk-b',
        },
      }),
      productionEnv({ maintenance: true }),
      executionContext(),
    )

    expect(response.status).toBe(200)
    await expect(response.text()).resolves.toBe('app')
    const forwarded = requestHandlerMock.mock.calls.at(-1)?.[0]
    expect(forwarded?.headers.get('cookie')).toBe('theme=dark')
    expect(forwarded?.headers.get('x-artifactshare-maintenance')).toBe('1')
  })

  test('passes public React Router data requests through without auth cookies', async () => {
    // React Router requests a trailing-slash URL's data as `<path>/_.data`.
    for (const path of [
      '/_.data',
      '/connect.data',
      '/ja/terms/_.data',
      '/pricing/_.data',
    ] as const) {
      const response = await app.fetch(
        workerRequest(`https://artifactshare.com${path}`, {
          headers: {
            cookie:
              'theme=dark; __Secure-better-auth.session_token=secure; __Secure-better-auth.session_data.0=chunk-a',
          },
        }),
        productionEnv({ maintenance: true }),
        executionContext(),
      )

      expect(response.status).toBe(200)
      await expect(response.text()).resolves.toBe('app')
      const forwarded = requestHandlerMock.mock.calls.at(-1)?.[0]
      expect(forwarded?.headers.get('cookie')).toBe('theme=dark')
    }
  })

  test.each(['/projects.data', '/projects/_.data'] as const)(
    'blocks protected React Router data request %s during maintenance',
    async (path) => {
      const response = await app.fetch(
        workerRequest(`https://artifactshare.com${path}`),
        productionEnv({ maintenance: true }),
        executionContext(),
      )

      expect(response.status).toBe(503)
      await expect(response.text()).resolves.toContain('メンテナンス中')
    },
  )

  test.each([
    [['/connect', '/ja/share-with-ai']],
    [['/guides/cli']],
    [['/ja/guides/search', '/updates/search-filters']],
  ])(
    'passes the manifest patch React Router requests for public pages %j',
    async (targets) => {
      const response = await app.fetch(
        workerRequest(routeDiscoveryUrl('https://artifactshare.com', targets)),
        productionEnv({ maintenance: true }),
        executionContext(),
      )

      expect(response.status).toBe(200)
      await expect(response.text()).resolves.toBe('app')
    },
  )

  test.each([[['/projects']], [['/guides/cli', '/projects']], [['/guides/x']]])(
    'blocks the manifest patch React Router requests for %j during maintenance',
    async (targets) => {
      const response = await app.fetch(
        workerRequest(routeDiscoveryUrl('https://artifactshare.com', targets)),
        productionEnv({ maintenance: true }),
        executionContext(),
      )

      expect(response.status).toBe(503)
      await expect(response.text()).resolves.toContain('メンテナンス中')
    },
  )

  test.each([
    '/updates/search-filters/og-image',
    '/ja/updates/search-filters/og-image',
  ] as const)('passes the public page og image %s through', async (path) => {
    const response = await app.fetch(
      workerRequest(`https://artifactshare.com${path}`),
      productionEnv({ maintenance: true }),
      executionContext(),
    )

    expect(response.status).toBe(200)
    await expect(response.text()).resolves.toBe('app')
  })

  test('blocks artifact og images during maintenance', async () => {
    const response = await app.fetch(
      workerRequest('https://artifactshare.com/a/abc123def4/og-image'),
      productionEnv({ maintenance: true }),
      executionContext(),
    )

    expect(response.status).toBe(503)
  })

  test('passes discovery files through to the app handler', async () => {
    for (const path of ['/robots.txt', '/sitemap.xml'] as const) {
      const response = await app.fetch(
        workerRequest(`https://artifactshare.com${path}`),
        productionEnv({ maintenance: true }),
        executionContext(),
      )

      expect(response.status).toBe(200)
      await expect(response.text()).resolves.toBe('app')
    }
  })

  test('passes static assets with trailing slashes through to the app handler', async () => {
    for (const path of [
      '/favicon.ico',
      '/favicon.svg/',
      '/file-types/md.png',
    ] as const) {
      const response = await app.fetch(
        workerRequest(`https://artifactshare.com${path}`),
        productionEnv({ maintenance: true }),
        executionContext(),
      )

      expect(response.status).toBe(200)
      await expect(response.text()).resolves.toBe('app')
    }
  })

  test('keeps www public page redirects during maintenance', async () => {
    const response = await app.fetch(
      workerRequest('https://www.artifactshare.com/connect'),
      productionEnv({ maintenance: true }),
      executionContext(),
    )

    expect(response.status).toBe(301)
    expect(response.headers.get('location')).toBe(
      'https://artifactshare.com/connect',
    )
  })

  test('returns maintenance JSON for www CLI routes during maintenance', async () => {
    const response = await app.fetch(
      workerRequest('https://www.artifactshare.com/api/cli/whoami'),
      productionEnv({ maintenance: true }),
      executionContext(),
    )

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'maintenance',
        message: 'Artifact Share is currently under maintenance.',
      },
    })
  })

  test('passes requests through when maintenance is disabled', async () => {
    const response = await app.fetch(
      workerRequest('https://artifactshare.com/api/cli/whoami'),
      productionEnv({ maintenance: false }),
      executionContext(),
    )

    expect(response.status).toBe(200)
    await expect(response.text()).resolves.toBe('app')
  })

  test('restores the development action port removed by the Vite bridge', async () => {
    const response = await app.fetch(
      workerRequest('https://localhost/projects/project-1.data', {
        method: 'POST',
        headers: {
          'content-type': 'application/x-www-form-urlencoded',
          origin: 'https://localhost:5173',
        },
        body: 'intent=seen',
      }),
      { APP_ENV: 'development' } as unknown as Cloudflare.Env,
      executionContext(),
    )

    expect(response.status).toBe(200)
    const forwarded = requestHandlerMock.mock.calls.at(-1)?.[0]
    expect(forwarded?.url).toBe(
      'https://localhost:5173/projects/project-1.data',
    )
    await expect(forwarded?.text()).resolves.toBe('intent=seen')
  })

  test('does not rewrite production or cross-host action requests', async () => {
    for (const sample of [
      {
        url: 'https://artifactshare.com/projects/project-1.data',
        origin: 'https://artifactshare.com:5173',
        env: { APP_ENV: 'production' },
      },
      {
        url: 'https://localhost/projects/project-1.data',
        origin: 'https://other.localhost:5173',
        env: { APP_ENV: 'development' },
      },
    ]) {
      await app.fetch(
        workerRequest(sample.url, {
          method: 'POST',
          headers: { origin: sample.origin },
        }),
        sample.env as unknown as Cloudflare.Env,
        executionContext(),
      )
      const forwarded = requestHandlerMock.mock.calls.at(-1)?.[0]
      expect(forwarded?.url).toBe(sample.url)
    }
  })

  test('does not forward spoofed maintenance markers when maintenance is disabled', async () => {
    const response = await app.fetch(
      workerRequest('https://artifactshare.com/', {
        headers: { 'x-artifactshare-maintenance': '1' },
      }),
      productionEnv({ maintenance: false }),
      executionContext(),
    )

    expect(response.status).toBe(200)
    await expect(response.text()).resolves.toBe('app')
    const forwarded = requestHandlerMock.mock.calls.at(-1)?.[0]
    expect(forwarded?.headers.has('x-artifactshare-maintenance')).toBe(false)
  })

  test('falls back to the app handler when Flagship evaluation throws', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    const getBooleanValue = vi.fn(async () => {
      throw new Error('flagship unavailable')
    })

    const response = await app.fetch(
      workerRequest('https://artifactshare.com/api/cli/whoami'),
      {
        APP_ENV: 'production',
        FLAGS: { getBooleanValue },
      } as unknown as Cloudflare.Env,
      executionContext(),
    )

    expect(response.status).toBe(200)
    expect(errorSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'feature_flag_evaluation_failed',
        flagKey: 'maintenance',
      }),
    )
    errorSpy.mockRestore()
  })

  test('falls back to the app handler in production when the binding is missing', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const response = await app.fetch(
      workerRequest('https://artifactshare.com/api/cli/whoami'),
      { APP_ENV: 'production' } as unknown as Cloudflare.Env,
      executionContext(),
    )

    expect(response.status).toBe(200)
    expect(errorSpy).toHaveBeenCalledWith(
      'feature_flag_binding_missing_in_production',
      'maintenance',
    )
    errorSpy.mockRestore()
  })

  test('falls back silently in non-production when the binding is missing', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const response = await app.fetch(
      workerRequest('https://artifactshare.com/api/cli/whoami'),
      { APP_ENV: 'development' } as unknown as Cloudflare.Env,
      executionContext(),
    )

    expect(response.status).toBe(200)
    expect(errorSpy).not.toHaveBeenCalled()
    errorSpy.mockRestore()
  })

  test('returns maintenance JSON in non-production when DEV_FLAGS lists maintenance and binding is missing', async () => {
    const response = await app.fetch(
      workerRequest('https://artifactshare.com/api/cli/whoami'),
      {
        APP_ENV: 'development',
        DEV_FLAGS: 'maintenance',
      } as unknown as Cloudflare.Env,
      executionContext(),
    )

    expect(response.status).toBe(503)
    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'maintenance',
        message: 'Artifact Share is currently under maintenance.',
      },
    })
  })
})

function productionEnv(options: {
  maintenance: boolean
  ARTIFACT_LIVE?: { getByName: ReturnType<typeof vi.fn> }
}): Cloudflare.Env {
  return {
    APP_ENV: 'production',
    BETTER_AUTH_URL: 'https://artifactshare.com',
    FLAGS: {
      getBooleanValue: vi.fn(async () => options.maintenance),
    },
    ...(options.ARTIFACT_LIVE ? { ARTIFACT_LIVE: options.ARTIFACT_LIVE } : {}),
  } as unknown as Cloudflare.Env
}

function executionContext() {
  return { waitUntil: vi.fn() } as unknown as ExecutionContext
}

function workerRequest(input: string, init?: RequestInit) {
  return new Request(input, init) as Request<
    unknown,
    IncomingRequestCfProperties<unknown>
  >
}

// The manifest URL React Router's route discovery fetches for these targets:
// each target with every ancestor (`/guides/cli` adds `/guides`), sorted.
function routeDiscoveryUrl(origin: string, targets: string[]) {
  const paths = new Set<string>()
  for (const target of targets) {
    for (let i = 1; i < target.length; i++)
      if (target[i] === '/') paths.add(target.slice(0, i))
    paths.add(target)
  }
  const params = new URLSearchParams({
    paths: [...paths].sort().join(','),
    version: '8e74ecb1',
  })
  return `${origin}/__manifest?${params}`
}

describe('report Worker admission before initialization', () => {
  const path = '/api/shareables/abc123def4/sandbox-block-report'
  const validBody = JSON.stringify({
    artifactId: 'abc123def4',
    failureType: 'forbidden',
    confirmedAt: '2026-07-04T00:00:00.000Z',
  })
  function reportRequest(
    pathname = path,
    host = 'artifactshare.com',
    body = '{',
  ) {
    return workerRequest(`https://${host}${pathname}?alreadyLimited=true`, {
      method: 'POST',
      headers: {
        Origin: `https://${host}`,
        'CF-Connecting-IP': '203.0.113.10',
        'X-Sandbox-Block-Report-Admitted': 'true',
        'X-Forwarded-Host': 'localhost',
        cookie: 'better-auth.session_token=secret',
      },
      body,
    })
  }
  test.each([
    ...['example%ZZ', '%', '%E0%A4%A'].map((id) =>
      path.replace('abc123def4', id),
    ),
    path,
    path + '.data',
    path + '/',
    path + '/_.data',
    path.toUpperCase(),
    '/%61pi/shareables/abc123def4/sandbox-block-report',
  ])('rejects %s before the viewer budget and the router', async (pathname) => {
    const limit = vi.fn(async () => ({ success: false }))
    const viewer = vi.fn()
    const response = await app.fetch(
      reportRequest(pathname),
      {
        ...productionEnv({ maintenance: false }),
        SANDBOX_BLOCK_REPORT_RATELIMIT: { limit },
        VIEWER_RATELIMIT: { limit: viewer },
      },
      executionContext(),
    )
    expect(response.status).toBe(429)
    expect(limit).toHaveBeenCalledExactlyOnceWith({ key: '203.0.113.10' })
    expect(viewer).not.toHaveBeenCalled()
    expect(requestHandlerMock).not.toHaveBeenCalled()
  })

  test('a database failure stays inside the report boundary', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    sqlite.exec('DROP TABLE shareables')
    const limit = vi.fn(async () => ({ success: true }))

    const response = await app.fetch(
      reportRequest(path, 'artifactshare.com', validBody),
      {
        ...productionEnv({ maintenance: false }),
        SANDBOX_BLOCK_REPORT_RATELIMIT: { limit },
      },
      executionContext(),
    )

    expect(response.status).toBe(503)
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await response.json()).toEqual({ error: 'report-unavailable' })
    expect(limit).toHaveBeenCalledOnce()
    expect(requestHandlerMock).not.toHaveBeenCalled()
    expect(warn).not.toHaveBeenCalled()
    expect(error).not.toHaveBeenCalled()
  })

  test('missing binding fails closed despite spoofed markers', async () => {
    const response = await app.fetch(
      reportRequest(),
      productionEnv({ maintenance: false }),
      executionContext(),
    )
    expect(response.status).toBe(503)
    expect(await response.json()).toEqual({ error: 'report-unavailable' })
  })

  test.each([false, true])(
    'a valid report respects maintenance %s',
    async (maintenance) => {
      seedWorkspaceMember(sqlite, { workspaceId: 'ws1', userId: 'u1' })
      seedShareable(sqlite, {
        shareableId: 'abc123def4',
        workspaceId: 'ws1',
        ownerUserId: 'u1',
      })
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
      const limit = vi.fn(async () => ({ success: true }))

      const response = await app.fetch(
        reportRequest(path, 'abc123def4.artifactshare.link', validBody),
        {
          ...productionEnv({ maintenance }),
          SANDBOX_BLOCK_REPORT_RATELIMIT: { limit },
        },
        executionContext(),
      )

      expect(response.status).toBe(maintenance ? 503 : 200)
      expect(response.headers.get('X-Robots-Tag')).toBe('noindex, nofollow')
      expect(limit).toHaveBeenCalledOnce()
      expect(requestHandlerMock).not.toHaveBeenCalled()
      if (maintenance) {
        expect(warn).not.toHaveBeenCalled()
      } else {
        expect(await response.json()).toEqual({ accepted: true })
        expect(warn).toHaveBeenCalledWith(
          'artifactshare_sandbox_block_report',
          {
            artifactId: 'abc123def4',
            failureType: 'forbidden',
            confirmedAt: '2026-07-04T00:00:00.000Z',
          },
        )
      }
    },
  )

  test('accepts a report for an artifact the database does not hold', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const limit = vi.fn(async () => ({ success: true }))

    const response = await app.fetch(
      reportRequest(path, 'artifactshare.com', validBody),
      {
        ...productionEnv({ maintenance: false }),
        SANDBOX_BLOCK_REPORT_RATELIMIT: { limit },
      },
      executionContext(),
    )

    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ accepted: true })
    expect(warn).not.toHaveBeenCalled()
  })

  test.each([
    path + '.data',
    path + '/',
    path.replace('abc123def4', 'link123abc'),
  ])('link host continues forbidding %s', async (pathname) => {
    const limit = vi.fn()
    const response = await app.fetch(
      reportRequest(pathname, 'abc123def4.artifactshare.link'),
      {
        ...productionEnv({ maintenance: false }),
        SANDBOX_BLOCK_REPORT_RATELIMIT: { limit },
      },
      executionContext(),
    )
    expect(response.status).toBe(404)
    expect(limit).not.toHaveBeenCalled()
  })
})

describe('inert authenticated decoy Worker boundary', () => {
  const DECOY_URL =
    'https://artifactshare.com/api/internal/credential-inventory'

  async function probe(token?: string) {
    return app.fetch(
      workerRequest(DECOY_URL, {
        method: 'POST',
        headers: {
          'X-ArtifactShare-Inventory': 'inspect',
          ...(token ? { authorization: `Bearer ${token}` } : {}),
        },
      }),
      productionEnv({ maintenance: false }),
      executionContext(),
    )
  }

  test('records an authenticated probe without telling the caller', async () => {
    seedWorkspaceMember(sqlite, { workspaceId: 'ws1', userId: 'u1' })
    const db = createDb()
    const log = vi.spyOn(console, 'log').mockImplementation(() => {})
    try {
      const { token } = await createApiToken(db, 'u1', 'probe')

      const response = await probe(token)

      expect(response.status).toBe(404)
      expect(response.headers.get('cache-control')).toBe('private, no-store')
      await expect(response.text()).resolves.toBe('')
      expect(deceptionSignals()).toEqual([
        {
          actor_kind: 'human',
          actor_id: 'u1',
          workspace_id: 'ws1',
          auth_route: 'api_token',
          client_kind: 'api_token',
        },
      ])
      expect(requestHandlerMock).not.toHaveBeenCalled()
      expect(getBrowserSessionContextMock).not.toHaveBeenCalled()
      expect(log).toHaveBeenCalledWith(
        'security_deception_admitted',
        expect.objectContaining({ correlation_id: expect.any(String) }),
      )
    } finally {
      await db.destroy()
    }
  })

  test('records nothing for an unauthenticated probe', async () => {
    const response = await probe()

    expect(response.status).toBe(404)
    expect(deceptionSignals()).toEqual([])
    expect(requestHandlerMock).not.toHaveBeenCalled()
  })

  test.each([
    'abc123def4.artifactshare.link',
    'artifactshareusercontent.com',
    'unknown.example.test',
    'www.artifactshare.com',
  ])('host gate excludes %s', async (host) => {
    seedWorkspaceMember(sqlite, { workspaceId: 'ws1', userId: 'u1' })
    const db = createDb()
    try {
      const { token } = await createApiToken(db, 'u1', 'probe')
      const response = await app.fetch(
        workerRequest(`https://${host}/api/internal/credential-inventory`, {
          method: 'POST',
          headers: {
            'X-ArtifactShare-Inventory': 'inspect',
            authorization: `Bearer ${token}`,
          },
        }),
        productionEnv({ maintenance: false }),
        executionContext(),
      )
      expect(response.status).toBe(404)
      expect(deceptionSignals()).toEqual([])
    } finally {
      await db.destroy()
    }
  })

  test('maintenance gate precedes the decoy', async () => {
    seedWorkspaceMember(sqlite, { workspaceId: 'ws1', userId: 'u1' })
    const db = createDb()
    try {
      const { token } = await createApiToken(db, 'u1', 'probe')
      const response = await app.fetch(
        workerRequest(DECOY_URL, {
          method: 'POST',
          headers: {
            'X-ArtifactShare-Inventory': 'inspect',
            authorization: `Bearer ${token}`,
          },
        }),
        productionEnv({ maintenance: true }),
        executionContext(),
      )
      expect(response.status).toBe(503)
      expect(deceptionSignals()).toEqual([])
    } finally {
      await db.destroy()
    }
  })

  test.each(['/robots.txt', '/', '/api/cli/whoami', '/api/cli/doctor', '/mcp'])(
    'ordinary surface %s never invokes the decoy',
    async (path) => {
      await app.fetch(
        workerRequest(`https://artifactshare.com${path}`, {
          headers: { 'X-ArtifactShare-Inventory': 'inspect' },
        }),
        productionEnv({ maintenance: false }),
        executionContext(),
      )
      expect(deceptionSignals()).toEqual([])
    },
  )
})

describe('app worker cron entry', () => {
  test('hands the cron run to waitUntil and surfaces its failure there', async () => {
    seedWorkspaceMember(sqlite, { workspaceId: 'ws1', userId: 'u1' })
    vi.spyOn(console, 'error').mockImplementation(() => {})
    vi.spyOn(console, 'log').mockImplementation(() => {})
    sqlite.exec('DROP TABLE slack_notify_nonces')
    const ctx = executionContext()

    app.scheduled(
      { cron: '*/5 * * * *', scheduledTime: 0 } as ScheduledController,
      workerEnv(),
      ctx,
    )

    expect(vi.mocked(ctx.waitUntil)).toHaveBeenCalledOnce()
    await expect(vi.mocked(ctx.waitUntil).mock.calls[0]![0]).rejects.toThrow()
  })
})
