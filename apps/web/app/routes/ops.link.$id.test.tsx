import { renderToStaticMarkup } from 'react-dom/server'
import {
  createMemoryRouter,
  createRequestHandler,
  Outlet,
  RouterProvider,
} from 'react-router'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import {
  LINK_OPS_TOKEN_TTL_SECONDS,
  signLinkOpsToken,
} from '~/lib/link-ops-token'

const state = vi.hoisted(() => ({
  suspended: null as null | { at: string; reason: string | null },
  visibility: 'link',
}))
const suspendLink = vi.hoisted(() => vi.fn())
const resumeLink = vi.hoisted(() => vi.fn())

vi.mock('cloudflare:workers', () => ({
  env: {
    APP_ENV: 'production',
    BETTER_AUTH_URL: 'https://artifactshare.com',
    LINK_OPS_ACTION_SECRET: 'ops-secret',
  },
}))
vi.mock('~/services/db.server', () => ({ createDb: () => ({}) }))
vi.mock('~/modules/sharing', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/modules/sharing')>()),
  LINK_SUSPENSION_REASON_MAX: 300,
  linkSuspensionState: async (_db: unknown, id: string) =>
    id === 'abc123def4'
      ? {
          shareableId: id,
          workspaceId: 'w'.repeat(21),
          visibility: state.visibility,
          title: 'report.html',
          suspendedAt: state.suspended?.at ?? null,
          suspendedReason: state.suspended?.reason ?? null,
        }
      : null,
  suspendLink,
  resumeLink,
}))

import * as opsRoute from './ops.link.$id'
import LinkOpsPage, { action, doneText, loader } from './ops.link.$id'

const params = { id: 'abc123def4' }
const base = 'https://artifactshare.com/ops/link/abc123def4'

async function token(shareableId = 'abc123def4', now = Date.now()) {
  return signLinkOpsToken(
    {
      shareableId,
      credentialId: 'credential-1234567890',
      source: { kind: 'judgment', id: 'judg-1' },
      now,
    },
    'ops-secret',
  )
}

function expiredToken() {
  return token(
    'abc123def4',
    Date.now() - (LINK_OPS_TOKEN_TTL_SECONDS + 60) * 1000,
  )
}

function load(url: string) {
  return loader({
    request: new Request(url),
    url: new URL(url),
    params,
    context: {},
  } as never)
}

function post(
  body: URLSearchParams,
  contentType = 'application/x-www-form-urlencoded',
) {
  return action({
    request: new Request(base, {
      method: 'POST',
      headers: { 'content-type': contentType },
      body,
    }),
    url: new URL(base),
    params,
    context: {},
  } as never)
}

function doneOf(result: Awaited<ReturnType<typeof action>>) {
  expect(result).toMatchObject({ status: 303 })
  const location = (result as Response).headers.get('Location')!
  return new URL(location).searchParams.get('done')
}

function renderPage(loaderData: unknown, actionData?: unknown) {
  const router = createMemoryRouter(
    [{ id: 'ops', path: '/', Component: LinkOpsPage }],
    {
      hydrationData: {
        loaderData: { ops: loaderData },
        ...(actionData ? { actionData: { ops: actionData } } : {}),
      },
    },
  )
  try {
    return renderToStaticMarkup(<RouterProvider router={router} />)
  } finally {
    router.dispose()
  }
}

async function loadedPage(search: string) {
  return renderPage(await load(`${base}?${search}`))
}

describe('link ops route', () => {
  beforeEach(() => {
    state.suspended = null
    state.visibility = 'link'
    suspendLink.mockReset().mockResolvedValue({
      kind: 'suspended',
      ownerNotice: 'sent',
    })
    resumeLink.mockReset().mockResolvedValue({
      kind: 'resumed',
      ownerNotice: 'skipped',
    })
  })

  afterEach(() => {
    vi.restoreAllMocks()
  })

  test('the page is not found without a valid token for this shareable', async () => {
    for (const url of [
      base,
      `${base}?token=garbage`,
      `${base}?token=${encodeURIComponent(await token('zzzz123456'))}`,
    ]) {
      await expect(load(url)).rejects.toMatchObject({ status: 404 })
    }
  })

  test('a valid token shows the state and lets an operator pause, then resume', async () => {
    const t = await token()
    const data = await load(`${base}?token=${encodeURIComponent(t)}`)
    expect(data).toMatchObject({
      expired: false,
      state: { shareableId: 'abc123def4', suspendedAt: null },
      token: t,
      done: null,
      anonymousUrl: 'https://abc123def4.artifactshare.link/',
    })

    const paused = await post(
      new URLSearchParams({ token: t, move: 'suspend', reason: 'Phishing' }),
    )
    expect(doneOf(paused)).toBe('suspended:sent')
    expect(suspendLink).toHaveBeenCalledWith(expect.anything(), {
      shareableId: 'abc123def4',
      reason: 'Phishing',
      credentialId: 'credential-1234567890',
      source: { kind: 'judgment', id: 'judg-1' },
    })

    const resumed = await post(
      new URLSearchParams({ token: t, move: 'resume' }),
    )
    expect(doneOf(resumed)).toBe('resumed:skipped')
    expect(doneText('resumed:skipped')).toContain('No owner email')
    expect(doneText('__proto__')).toBe('不明な結果 / Unknown result')
  })

  test('a POST without a form body or token is not found and moves nothing', async () => {
    await expect(
      post(new URLSearchParams({ move: 'suspend' }), 'text/plain'),
    ).rejects.toMatchObject({ status: 404 })
    expect(suspendLink).not.toHaveBeenCalled()
  })

  test('a failed move stays on the page with the typed reason and an error, and keeps the reason out of the URL', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {})
    suspendLink.mockRejectedValue(new Error('D1 unavailable'))
    const t = await token()

    const failed = await post(
      new URLSearchParams({
        token: t,
        move: 'suspend',
        reason: 'Phishing kit',
      }),
    )

    expect(failed).not.toBeInstanceOf(Response)
    expect(failed).toMatchObject({
      done: { problem: true, en: expect.stringContaining('The change failed') },
      reason: 'Phishing kit',
    })
    const html = renderPage(
      await load(`${base}?token=${encodeURIComponent(t)}`),
      failed,
    )
    expect(html).toMatch(
      /<div role="status"><div data-slot="alert" class="[^"]*text-destructive[^"]*" tabindex="-1">/,
    )
    expect(html).toContain('>Phishing kit</textarea>')
    expect(html).toContain('12 / 300')
  })

  test('a reason longer than the limit in code points is refused and kept, and the limit counts emoji once', async () => {
    const t = await token()
    const tooLong = '🙂'.repeat(301)
    const refused = await post(
      new URLSearchParams({ token: t, move: 'suspend', reason: tooLong }),
    )
    expect(refused).toMatchObject({ done: { problem: true }, reason: tooLong })
    expect(suspendLink).not.toHaveBeenCalled()

    const atLimit = await post(
      new URLSearchParams({
        token: t,
        move: 'suspend',
        reason: '🙂'.repeat(300),
      }),
    )
    expect(doneOf(atLimit)).toBe('suspended:sent')
    const html = await loadedPage(`token=${encodeURIComponent(t)}`)
    expect(html).not.toContain('maxLength')
    expect(html).not.toContain('maxlength')
  })

  test('an expired but genuine token explains itself, and a move only returns to that page', async () => {
    const t = await expiredToken()
    const response = await load(`${base}?token=${encodeURIComponent(t)}`)
    expect(response).toMatchObject({
      data: { expired: true },
      init: { status: 404 },
    })
    expect(renderPage({ expired: true })).toContain(
      '最新のアラートからリンクを開き直してください',
    )

    const moved = await post(new URLSearchParams({ token: t, move: 'suspend' }))
    expect(doneOf(moved)).toBeNull()
    expect(suspendLink).not.toHaveBeenCalled()

    const [body] = t.split('.')
    await expect(
      load(`${base}?token=${encodeURIComponent(`${body}.forged`)}`),
    ).rejects.toMatchObject({ status: 404 })
  })

  test('a link-shared file offers a destructive Pause, and every page keeps an empty status region', async () => {
    const t = encodeURIComponent(await token())
    const html = await loadedPage(`token=${t}`)
    expect(html).toContain('<main lang="ja"')
    expect(html).toContain('<div role="status"></div>')
    expect(html).toMatch(/data-variant="destructive"[^>]*>.*Pause link sharing/)
    expect(html).toContain('name="reason"')
    expect(html).toContain('aria-describedby="ops-reason-count"')
    expect(html).toContain('Anyone with the link')
    expect(html).toContain('Anonymous link')
    expect(html).toMatch(
      /No action needed.*Changes nothing and records nothing/,
    )
  })

  test('a result lands as a focusable notice inside the live region', async () => {
    const t = encodeURIComponent(await token())
    const html = await loadedPage(`token=${t}&done=suspended:sent`)
    expect(html).toMatch(
      /<div role="status"><div data-slot="alert" class="[^"]*" tabindex="-1">.*Link sharing is paused\. The owner was emailed\./,
    )
    expect(html).not.toContain('role="alert"')
  })

  test('a file that is not link-shared hides Pause and says so first', async () => {
    state.visibility = 'workspace'
    const t = encodeURIComponent(await token())
    const html = await loadedPage(`token=${t}`)
    expect(html).toContain('This file is not link-shared')
    expect(html).toContain('Everyone in the workspace')
    expect(html).not.toContain('Anonymous link')
    expect(html).not.toContain('name="reason"')
    expect(html).not.toContain('Pause link sharing')

    state.visibility = 'link'
    expect(await loadedPage(`token=${t}`)).toContain('Pause link sharing')
  })

  test('a paused file offers Resume and shows when it was paused, with its time zone', async () => {
    state.suspended = { at: '2026-12-01T03:04:00.000Z', reason: 'Phishing' }
    const html = await loadedPage(`token=${encodeURIComponent(await token())}`)
    expect(html).toContain('Resume link sharing')
    expect(html).not.toContain('name="reason"')
    expect(html).toContain('<time dateTime="2026-12-01T03:04:00.000Z">')
    expect(html).toContain('2026/12/01 03:04 UTC')
  })
})

describe('link ops route through the request handler', () => {
  beforeEach(() => {
    state.suspended = null
    state.visibility = 'link'
    suspendLink.mockReset().mockResolvedValue({
      kind: 'suspended',
      ownerNotice: 'sent',
    })
  })

  test('a script-driven POST to the .data URL redirects to the page, not to the .data URL', async () => {
    const t = await token()
    const response = await handler()(
      new Request(`${base}.data?token=${encodeURIComponent(t)}`, {
        method: 'POST',
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({ token: t, move: 'suspend', reason: 'x' }),
      }),
    )
    const body = await response.text()
    expect(suspendLink).toHaveBeenCalledTimes(1)
    const location = `https://artifactshare.com/ops/link/abc123def4?token=${encodeURIComponent(t)}&done=suspended%3Asent`
    expect(body).toContain(location)
    expect(body).not.toContain('.data?')
  })
})

function handler() {
  const route = (id: string, path: string, parentId?: string) => ({
    id,
    path,
    parentId,
    module: `${id}.js`,
    hasAction: id === 'ops',
    hasLoader: id === 'ops',
    hasClientAction: false,
    hasClientLoader: false,
    hasClientMiddleware: false,
    hasErrorBoundary: false,
    clientActionModule: undefined,
    clientLoaderModule: undefined,
    clientMiddlewareModule: undefined,
    hydrateFallbackModule: undefined,
  })
  return createRequestHandler(
    {
      entry: {
        module: {
          default: () => new Response('document'),
          handleError: () => {},
        },
      },
      routes: {
        root: { id: 'root', path: '', module: { default: Outlet } },
        ops: {
          id: 'ops',
          parentId: 'root',
          path: 'ops/link/:id',
          module: opsRoute as never,
        },
      },
      assets: {
        routes: {
          root: route('root', ''),
          ops: route('ops', 'ops/link/:id', 'root'),
        },
        entry: { module: 'entry.js', imports: [] },
        url: 'manifest.js',
        version: 'test',
      },
      publicPath: '/',
      assetsBuildDirectory: 'build/client',
      future: {},
      ssr: true,
      isSpaMode: false,
      prerender: [],
      routeDiscovery: { mode: 'initial', manifestPath: '/__manifest' },
    },
    'test',
  )
}
