import type { SessionUser } from '~/lib/user'
import {
  agentAuthority,
  botSessionUser,
  sessionUser,
} from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { securityAuditFixture } from '~/test/security-audit-fixture'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const requireUserApiWithBearerMiddlewareMock = vi.hoisted(() => vi.fn())
const createDbMock = vi.hoisted(() => vi.fn())
const getPublisherDownloadFileMock = vi.hoisted(() => vi.fn())
const getCliDownloadManifestMock = vi.hoisted(() => vi.fn())
const authorizeAgentArtifactReadMock = vi.hoisted(() => vi.fn())

vi.mock('~/middleware/auth', () => ({
  requireUserApiWithBearerMiddleware: requireUserApiWithBearerMiddlewareMock,
}))
vi.mock('~/services/db.server', () => ({
  createDb: createDbMock,
  withDb: (fn: (db: unknown) => unknown) => fn(createDbMock()),
}))
vi.mock('~/modules/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/modules/access')>()),
  loadPublisherArtifact: vi.fn(async () => ({ artifact_kind: 'html_page' })),
  authorizeAgentArtifactRead: authorizeAgentArtifactReadMock,
}))
vi.mock('~/services/cli/cli-download.server', () => ({
  getCliDownloadManifest: getCliDownloadManifestMock,
  getPublisherDownloadFile: getPublisherDownloadFileMock,
}))

import { loader } from './api.cli.artifacts.$id.download'
import { loadPublisherArtifact } from '~/modules/access'

let viewer: SessionUser = sessionUser()
let authority: CliAuthority | null = null

describe('/api/cli/artifacts/:id/download', () => {
  beforeEach(() => {
    authority = null
    requireUserApiWithBearerMiddlewareMock.mockReset()
    createDbMock.mockReset()
    getCliDownloadManifestMock.mockReset()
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
    expect(getCliDownloadManifestMock).not.toHaveBeenCalled()
  })

  test('publisher exact download streams source with restrictive attachment headers instead of a manifest', async () => {
    authority = {
      kind: 'publisher',
      familyId: 'family1',
      workspaceId: 'ws1',
      publisherClientId: 'client1',
      publisherClientName: 'Reports',
    }
    getPublisherDownloadFileMock.mockResolvedValue({
      kind: 'ok',
      file: { content_type: 'text/html' },
      object: { body: new Blob(['<p>Report</p>']).stream(), size: 13 },
    })
    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      request: new Request(
        'https://example.test/api/cli/artifacts/abc123def4/download',
      ),
    } as never)
    expect(response.status).toBe(200)
    expect(response.headers.get('content-disposition')).toBe('attachment')
    expect(response.headers.get('cache-control')).toContain('no-store')
    expect(response.headers.get('x-content-type-options')).toBe('nosniff')
    expect(response.headers.get('content-security-policy')).toContain(
      "default-src 'none'",
    )
    expect(await response.text()).toBe('<p>Report</p>')
    expect(getCliDownloadManifestMock).not.toHaveBeenCalled()
  })

  test('publisher download of a file whose stored source is gone answers 409, not an empty attachment', async () => {
    authority = {
      kind: 'publisher',
      familyId: 'family1',
      workspaceId: 'ws1',
      publisherClientId: 'client1',
      publisherClientName: 'Reports',
    }
    getPublisherDownloadFileMock.mockResolvedValue({
      kind: 'ok',
      file: { content_type: 'text/html' },
      object: { body: null, size: 13 },
    })
    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      request: new Request(
        'https://example.test/api/cli/artifacts/abc123def4/download',
      ),
    } as never)
    expect(response.status).toBe(409)
    expect(response.headers.get('content-disposition')).toBeNull()
  })

  test.each(['sha-index', '', 'publisher-static-site'])(
    'returns a download manifest preserving sha256=%j',
    async (sha256) => {
      const publisher = sha256 === 'publisher-static-site'
      const publisherAuthority: CliAuthority = {
        kind: 'publisher',
        familyId: 'family1',
        workspaceId: 'ws1',
        publisherClientId: 'client1',
        publisherClientName: 'Reports',
      }
      if (publisher) {
        authority = publisherAuthority
        vi.mocked(loadPublisherArtifact).mockResolvedValueOnce({
          artifact_kind: 'static_site',
        } as never)
      }
      getCliDownloadManifestMock.mockResolvedValue({
        kind: 'ok',
        data: {
          id: 'abc123def4',
          share_url: 'https://artifactshare.test/a/abc123def4',
          version_id: 'ver123',
          artifact_kind: publisher ? 'static_site' : 'markdown_page',
          files: [
            {
              path: '/index.md',
              size_bytes: 8,
              content_type: 'text/markdown',
              sha256,
            },
          ],
          total_size_bytes: 8,
        },
      })

      const response = await loader({
        url: new URL(
          'https://artifactshare.test/api/cli/artifacts/abc123def4/download',
        ),
        context: routeContext({ user: viewer, cliAuthority: authority }),
        params: { id: 'abc123def4' },
        request: new Request(
          publisher
            ? 'http://internal.invalid/api/cli/artifacts/abc123def4/download'
            : 'https://artifactshare.test/api/cli/artifacts/abc123def4/download',
        ),
      } as never)
      const body = (await response.json()) as {
        id: string
        version_id: string
        files: Array<{ path: string; sha256: string }>
      }

      expect(response.status).toBe(200)
      expect(body.id).toBe('abc123def4')
      expect(body.version_id).toBe('ver123')
      expect(body.files[0]?.path).toBe('/index.md')
      expect(body.files[0]?.sha256).toBe(sha256)
      expect(getCliDownloadManifestMock).toHaveBeenCalledWith(
        expect.anything(),
        viewer,
        {
          id: 'abc123def4',
          baseUrl: 'https://artifactshare.test',
          ...(publisher ? { publisherAuthority } : {}),
        },
      )
    },
  )

  test('returns not-found without leaking missing or inaccessible artifacts', async () => {
    getCliDownloadManifestMock.mockResolvedValue({ kind: 'not-found' })

    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'nope' },
      request: new Request(
        'https://artifactshare.test/api/cli/artifacts/nope/download',
      ),
    } as never)
    const body = (await response.json()) as { error: { code: string } }

    expect(response.status).toBe(404)
    expect(body.error.code).toBe('not-found')
  })

  test('a bot fetching the manifest leaves an audit row and a failed write keeps the manifest', async () => {
    authorizeAgentArtifactReadMock.mockResolvedValue({
      kind: 'authorized',
      authorization: { viewerWorkspaceId: 'ws1' },
    })
    getCliDownloadManifestMock.mockResolvedValue({
      kind: 'ok',
      data: {
        id: 'abc123def4',
        share_url: 'https://artifactshare.test/a/abc123def4',
        version_id: 'ver123',
        artifact_kind: 'markdown_page',
        files: [
          {
            path: '/index.md',
            size_bytes: 8,
            content_type: 'text/markdown',
            sha256: 'sha-index',
          },
        ],
        total_size_bytes: 8,
      },
    })
    for (const broken of [false, true]) {
      const audit = securityAuditFixture()
      createDbMock.mockReturnValue(audit.db)
      if (broken) await audit.breakAuditTable()
      const response = await loader({
        url: new URL(
          'https://artifactshare.test/api/cli/artifacts/abc123def4/download',
        ),
        context: routeContext({
          user: botSessionUser(),
          cliAuthority: agentAuthority(),
          ctx: audit.ctx,
        }),
        params: { id: 'abc123def4' },
        request: new Request(
          'https://artifactshare.test/api/cli/artifacts/abc123def4/download',
        ),
      } as never)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ id: 'abc123def4' })
      if (broken) await audit.settled()
      else
        expect(await audit.records()).toMatchObject([
          {
            actor_type: 'bot',
            actor_id: 'bot1',
            subject_type: 'shareable',
            subject_id: 'abc123def4',
            action: 'artifact.read',
          },
        ])
    }
  })
})

vi.mock('cloudflare:workers', () => ({ env: {} }))
