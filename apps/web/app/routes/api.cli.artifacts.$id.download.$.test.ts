import type { SessionUser } from '~/lib/user'
import {
  botSessionUser,
  agentAuthority,
  sessionUser,
} from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { securityAuditFixture } from '~/test/security-audit-fixture'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { sql } from 'kysely'
import { createRequestHandler, type ServerBuild } from 'react-router'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const requireUserApiWithBearerMiddlewareMock = vi.hoisted(() => vi.fn())
const createDbMock = vi.hoisted(() => vi.fn())
const getCliDownloadFileMock = vi.hoisted(() => vi.fn())

vi.mock('~/middleware/auth', () => ({
  requireUserApiWithBearerMiddleware: requireUserApiWithBearerMiddlewareMock,
}))
vi.mock('~/services/db.server', () => ({
  createDb: createDbMock,
  withDb: (fn: (db: unknown) => unknown) => fn(createDbMock()),
}))
vi.mock('~/services/cli/cli-download.server', () => ({
  getCliDownloadFile: getCliDownloadFileMock,
}))

import { loader } from './api.cli.artifacts.$id.download.$'

let viewer: SessionUser = sessionUser()
let authority: CliAuthority | null = null

describe('/api/cli/artifacts/:id/download/*', () => {
  beforeEach(() => {
    authority = null
    requireUserApiWithBearerMiddlewareMock.mockReset()
    createDbMock.mockReset()
    getCliDownloadFileMock.mockReset()
    createDbMock.mockReturnValue({
      destroy: vi.fn().mockResolvedValue(undefined),
    })
    viewer = sessionUser({
      id: 'u1',
      email: 'owner@example.com',
      name: 'Owner',
      image: null,
      workspaceId: 'ws1',
      hd: 'example.com',
      locale: 'en',
    })
  })

  test('denies an unknown authority for GET before accessing artifact or project data', async () => {
    authority = {
      kind: 'unknown',
    } as unknown as CliAuthority
    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4', '*': 'index.md' },
      request: new Request(
        'https://example.test/api/cli/artifacts/abc123def4?q=report',
        { method: 'GET' },
      ),
    } as never)
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'scope-denied' },
    })
    expect(getCliDownloadFileMock).not.toHaveBeenCalled()
  })

  test.each([
    [
      '/data/AA から BB CC_dd.data',
      'data/AA%20%E3%81%8B%E3%82%89%20BB%20CC_dd%2Edata',
    ],
    ['/assets.v1/app.min.js', 'assets%2Ev1/app%2Emin%2Ejs'],
    ['/data/literal%2E%23%3F.data', 'data/literal%252E%2523%253F%2Edata'],
  ])('downloads %s through the real router', async (path, encodedPath) => {
    const bytes = 'selected data bytes'
    getCliDownloadFileMock.mockImplementation(async (_db, _user, input) =>
      input.path === path
        ? {
            kind: 'ok',
            file: { path, content_type: 'application/octet-stream' },
            object: { body: new Blob([bytes]).stream(), size: bytes.length },
          }
        : { kind: 'not-found' },
    )
    const routedLoader = vi.fn(loader)
    // Resource routes have no default component; ServerBuild requires one.
    const handler = createRequestHandler(
      {
        entry: { module: { default: () => new Response('document') } },
        routes: {
          download: {
            id: 'download',
            path: 'api/cli/artifacts/:id/download/*',
            module: { loader: routedLoader },
          },
        },
        assets: { routes: {}, entry: { module: '' }, url: '', version: 'test' },
        publicPath: '/',
        assetsBuildDirectory: 'build/client',
        future: {},
        ssr: true,
        isSpaMode: false,
        prerender: [],
        routeDiscovery: { mode: 'initial', manifestPath: '/__manifest' },
      } as unknown as ServerBuild,
      'test',
    )
    const response = await handler(
      new Request(
        `https://artifactshare.test/api/cli/artifacts/site123abc/download/${encodedPath}`,
      ),
      routeContext({ user: viewer }),
    )
    expect(routedLoader.mock.calls[0]?.[0].params['*']).toBe(path.slice(1))
    expect(getCliDownloadFileMock).toHaveBeenLastCalledWith(
      expect.anything(),
      expect.anything(),
      { id: 'site123abc', path },
    )
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe(
      'application/octet-stream',
    )
    expect(response.headers.get('content-length')).toBe(String(bytes.length))
    expect(await response.text()).toBe(bytes)
    expectDownloadSecurityHeaders(response)
    if (path.endsWith('.data')) {
      // Before the CLI fix this success assertion failed: Single Fetch stripped
      // .data, producing the splat "data/AA から BB CC_dd" and a missing file.
      const literalUrl = new URL(
        `/api/cli/artifacts/site123abc/download/${path.split('/').filter(Boolean).map(encodeURIComponent).join('/')}`,
        'https://artifactshare.test',
      )
      const literalResponse = await handler(
        new Request(literalUrl),
        routeContext({ user: viewer }),
      )
      expect(routedLoader.mock.calls.at(-1)?.[0].params['*']).toBe(
        path.slice(1, -5),
      )
      expect(getCliDownloadFileMock).toHaveBeenLastCalledWith(
        expect.anything(),
        expect.anything(),
        { id: 'site123abc', path: path.slice(0, -5) },
      )
      expect(literalResponse.status).toBe(404)
      await literalResponse.text()
    }
  })

  test('returns the selected file stream', async () => {
    getCliDownloadFileMock.mockResolvedValue({
      kind: 'ok',
      file: {
        path: '/assets/app.js',
        size_bytes: 14,
        content_type: 'text/javascript',
        sha256: 'sha-app',
      },
      object: {
        body: new Blob(['console.log(1)']).stream(),
        size: 14,
      },
    })

    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'site123abc', '*': 'assets/app.js' },
    } as never)

    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('text/javascript')
    expect(response.headers.get('content-length')).toBe('14')
    expectDownloadSecurityHeaders(response)
    expect(await response.text()).toBe('console.log(1)')
    expect(getCliDownloadFileMock).toHaveBeenCalledWith(
      expect.anything(),
      viewer,
      {
        id: 'site123abc',
        path: '/assets/app.js',
      },
    )
  })

  test.each([
    ['text/html', '<script>alert(1)</script>'],
    ['image/svg+xml', '<svg><script>alert(1)</script></svg>'],
  ])(
    'returns active MIME %s with download security headers',
    async (contentType, body) => {
      getCliDownloadFileMock.mockResolvedValue({
        kind: 'ok',
        file: {
          path: '/index',
          size_bytes: body.length,
          content_type: contentType,
          sha256: 'sha',
        },
        object: { body: new Blob([body]).stream(), size: body.length },
      })
      const response = await loader({
        context: routeContext({ user: viewer, cliAuthority: authority }),
        params: { id: 'site123abc', '*': 'index' },
      } as never)
      expect(response.headers.get('content-type')).toBe(contentType)
      expect(response.headers.get('content-length')).toBe(String(body.length))
      expect(await response.text()).toBe(body)
      expectDownloadSecurityHeaders(response)
    },
  )

  test('returns not-found for unavailable paths', async () => {
    getCliDownloadFileMock.mockResolvedValue({ kind: 'not-found' })

    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'site123abc', '*': 'missing.js' },
    } as never)
    const body = (await response.json()) as { error: { code: string } }

    expect(response.status).toBe(404)
    expect(body.error.code).toBe('not-found')
  })

  test('a bot downloading a file leaves an audit row and a failed write keeps the file', async () => {
    for (const broken of [false, true]) {
      getCliDownloadFileMock.mockResolvedValue({
        kind: 'ok',
        file: {
          path: '/assets/app.js',
          size_bytes: 14,
          content_type: 'text/javascript',
          sha256: 'sha-app',
        },
        object: { body: new Blob(['console.log(1)']).stream(), size: 14 },
      })
      const audit = securityAuditFixture()
      for (const row of [
        sql`INSERT INTO workspaces (id, name, plan, created_at) VALUES ('ws1', 'Example', 'team', '2026-01-01')`,
        sql`INSERT INTO users (id, email, email_verified, name, kind, workspace_id, created_at, updated_at) VALUES ('bot1', 'bot1@example.test', 1, 'Test Bot', 'bot', 'ws1', '2026-01-01', '2026-01-01')`,
        sql`INSERT INTO artifact_containers (id, workspace_id, kind, name, base_visibility, created_by_id, created_at, updated_at) VALUES ('project-1', 'ws1', 'project', 'Approved project', 'workspace', 'bot1', '2026-01-01', '2026-01-01')`,
        sql`INSERT INTO shareables (id, workspace_id, owner_user_id, container_id, name, artifact_kind, visibility, created_at, updated_at) VALUES ('site123abc', 'ws1', 'bot1', 'project-1', 'Site', 'static_site', 'workspace', '2026-01-01', '2026-01-01')`,
      ])
        await row.execute(audit.db)
      createDbMock.mockReturnValue(audit.db)
      if (broken) await audit.breakAuditTable()
      const response = await loader({
        context: routeContext({
          user: botSessionUser(),
          cliAuthority: agentAuthority(),
          ctx: audit.ctx,
        }),
        params: { id: 'site123abc', '*': 'assets/app.js' },
      } as never)
      expect(response.status).toBe(200)
      expect(await response.text()).toBe('console.log(1)')
      if (broken) await audit.settled()
      else
        expect(await audit.records()).toEqual([
          {
            workspace_id: 'ws1',
            actor_type: 'bot',
            actor_id: 'bot1',
            client_type: 'cli_family',
            client_id: 'family-1',
            subject_type: 'shareable',
            subject_id: 'site123abc',
            action: 'artifact.read',
          },
        ])
    }
  })
})

function expectDownloadSecurityHeaders(response: Response) {
  expect(response.headers.get('content-disposition')).toBe('attachment')
  expect(response.headers.get('x-content-type-options')).toBe('nosniff')
  expect(response.headers.get('cache-control')).toBe('private, no-store')
  expect(response.headers.get('content-security-policy')).toBe(
    "default-src 'none'; frame-ancestors 'none'; form-action 'none'",
  )
}

vi.mock('cloudflare:workers', () => ({ env: {} }))
