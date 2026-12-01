import { beforeEach, expect, test, vi } from 'vitest'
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

function env(): Cloudflare.Env {
  return {
    APP_ENV: 'production',
    BETTER_AUTH_URL: 'https://artifactshare.com',
    FLAGS: { getBooleanValue: async () => false },
  } as unknown as Cloudflare.Env
}

function executionContext() {
  return { waitUntil: vi.fn() } as unknown as ExecutionContext
}

function anchored(ctx: ExecutionContext): Array<Promise<unknown>> {
  return vi.mocked(ctx.waitUntil).mock.calls.map(([promise]) => promise)
}

function appRequest(url: string, init?: RequestInit) {
  return new Request(url, init) as Request<
    unknown,
    IncomingRequestCfProperties<unknown>
  >
}

beforeEach(() => {
  startWorkerDatabase()
})

// One isolate's worth of requests in order: a request the entry answers on its
// own must not start the lazy initialization, the first request that reaches
// the application must anchor it to waitUntil rather than to that request, and
// no later request may anchor it again. A per-request promise would leave an
// aborted client's pending initialization hanging every later request.
test('anchors auth and the server build to waitUntil once per isolate', async () => {
  const refused = executionContext()
  await app.fetch(
    appRequest('https://login.artifactshare.link/sign-in'),
    env(),
    refused,
  )
  expect(anchored(refused)).toEqual([])
  expect(requestHandlerMock).not.toHaveBeenCalled()

  const first = executionContext()
  await app.fetch(
    appRequest('https://artifactshare.com/some-page'),
    env(),
    first,
  )
  expect(requestHandlerMock).toHaveBeenCalledOnce()
  expect(anchored(first)).toHaveLength(2)
  await expect(Promise.all(anchored(first))).resolves.toHaveLength(2)

  const later = executionContext()
  await app.fetch(
    appRequest('https://artifactshare.com/another-page'),
    env(),
    later,
  )
  expect(requestHandlerMock).toHaveBeenCalledTimes(2)
  expect(anchored(later)).toEqual([])
})
