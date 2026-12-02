import type { CliAuthority } from '~/lib/cli-authority-policy'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import type { SessionUser } from '~/lib/user'
import {
  agentAuthority,
  botSessionUser,
  publisherAuthority,
  sessionUser,
} from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { securityAuditFixture } from '~/test/security-audit-fixture'

const requireUserApiWithBearerMiddlewareMock = vi.hoisted(() => vi.fn())
const createDbMock = vi.hoisted(() => vi.fn())
const getArtifactReadbackMock = vi.hoisted(() => vi.fn())
const getPublisherArtifactReadbackMock = vi.hoisted(() => vi.fn())
const deleteShareableMock = vi.hoisted(() => vi.fn())
const authorizeAgentArtifactReadMock = vi.hoisted(() => vi.fn())

vi.mock('~/middleware/auth', () => ({
  requireUserApiWithBearerMiddleware: requireUserApiWithBearerMiddlewareMock,
}))
vi.mock('~/services/db.server', () => ({
  createDb: createDbMock,
  withDb: (fn: (db: unknown) => unknown) => fn(createDbMock()),
}))
vi.mock('~/services/artifact/artifact-readback-service.server', () => ({
  getCliArtifactReadback: getArtifactReadbackMock,
  getPublisherArtifactReadback: getPublisherArtifactReadbackMock,
}))
vi.mock('~/services/shareable/shareable-delete.server', () => ({
  deleteShareable: deleteShareableMock,
}))
vi.mock('~/modules/access', async (original) => ({
  ...(await original<typeof import('~/modules/access')>()),
  authorizeAgentArtifactRead: authorizeAgentArtifactReadMock,
}))

import { action, loader } from './api.cli.artifacts.$id'

const owner = sessionUser({
  email: 'owner@example.com',
  name: 'Owner',
  hd: 'example.com',
  locale: 'en',
})

let viewer: SessionUser = owner
let authority: CliAuthority | null = null

describe('/api/cli/artifacts/:id', () => {
  beforeEach(() => {
    viewer = owner
    authority = null
    requireUserApiWithBearerMiddlewareMock.mockReset()
    createDbMock.mockReset()
    getArtifactReadbackMock.mockReset()
    getPublisherArtifactReadbackMock.mockReset()
    deleteShareableMock.mockReset()
    authorizeAgentArtifactReadMock.mockReset()
    createDbMock.mockReturnValue({
      destroy: vi.fn().mockResolvedValue(undefined),
    })
  })

  test.each(['human', 'agent'])(
    '%s static metadata requires explicit negotiation',
    async (kind) => {
      if (kind === 'agent') {
        authority = agentAuthority()
        authorizeAgentArtifactReadMock.mockResolvedValue({
          kind: 'authorized',
          authorization: { viewerWorkspaceId: 'ws1' },
        })
      }
      const data = {
        id: 'abc123def4',
        title: 'Site',
        share_url: 'https://example.com/a/abc123def4',
        version_id: 'v1',
        artifact_kind: 'static_site',
        visibility: 'private',
        project_id: null,
        link_expires_at: null,
        retain_versions: 3,
        version_count: 2,
        total_size_bytes: 18,
      }
      getArtifactReadbackMock.mockImplementation(async (_db, _user, args) =>
        args.allowStaticMetadata
          ? { kind: 'ok', data }
          : { kind: 'unsupported-kind', artifactKind: 'static_site' },
      )
      for (const optIn of [false, true]) {
        const url = new URL('https://example.com/api/cli/artifacts/abc123def4')
        const response = await loader({
          context: routeContext({ user: viewer, cliAuthority: authority }),
          params: { id: 'abc123def4' },
          url,
          request: new Request(url, {
            headers: optIn ? { 'X-ArtifactShare-Static-Metadata': '1' } : {},
          }),
        } as never)
        expect(response.status).toBe(optIn ? 200 : 400)
        expect(await response.json()).toMatchObject(
          optIn ? data : { error: { code: 'unsupported-kind' } },
        )
      }
    },
  )

  for (const version of ['', 'v1']) {
    test(`publisher rejects presence of version_id=${version} before validation or source lookup`, async () => {
      authority = publisherAuthority()
      const response = await loader({
        request: new Request(
          'https://example.com/api/cli/artifacts/abc123def4',
        ),
        context: routeContext({ user: viewer, cliAuthority: authority }),
        params: { id: 'abc123def4' },
        url: new URL(
          `https://example.test/api/cli/artifacts/abc123def4?version_id=${version}`,
        ),
      } as never)
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({
        error: { code: 'scope-denied' },
      })
      expect(getArtifactReadbackMock).not.toHaveBeenCalled()
    })
  }
  for (const include of ['versions', 'comments']) {
    test(`publisher is refused include=${include} before any readback`, async () => {
      authority = publisherAuthority()
      getPublisherArtifactReadbackMock.mockResolvedValue({
        kind: 'ok',
        data: { id: 'abc123def4' },
      })
      const url = new URL(
        `https://example.test/api/cli/artifacts/abc123def4?include=${include}`,
      )
      const response = await loader({
        request: new Request(url),
        context: routeContext({ user: viewer, cliAuthority: authority }),
        params: { id: 'abc123def4' },
        url,
      } as never)
      expect(response.status).toBe(403)
      expect(await response.json()).toMatchObject({
        error: { code: 'scope-denied' },
      })
      expect(getPublisherArtifactReadbackMock).not.toHaveBeenCalled()
    })
  }
  test('read adapter forwards version selection and maps removed versions to 410', async () => {
    getArtifactReadbackMock.mockResolvedValue({ kind: 'version-removed' })
    const response = await loader({
      request: new Request('https://example.com/api/cli/artifacts/abc123def4'),
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      url: new URL(
        'https://example.test/api/cli/artifacts/abc123def4?version_id=%20v1%20',
      ),
    } as never)
    expect(response.status).toBe(410)
    expect(await response.json()).toMatchObject({
      error: { code: 'version-removed' },
    })
    expect(getArtifactReadbackMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ version_id: 'v1' }),
    )
  })
  test('blank historical selection is invalid, never a current read', async () => {
    const response = await loader({
      request: new Request('https://example.com/api/cli/artifacts/abc123def4'),
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      url: new URL(
        'https://example.test/api/cli/artifacts/abc123def4?version_id=%20',
      ),
    } as never)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      error: { code: 'invalid-version-id' },
    })
    expect(getArtifactReadbackMock).not.toHaveBeenCalled()
  })
  test('denies an unknown authority for GET before accessing artifact or project data', async () => {
    authority = {
      kind: 'unknown',
    } as unknown as CliAuthority
    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4', '*': 'index.md' },
      url: new URL(
        'https://example.test/api/cli/artifacts/abc123def4?q=report',
      ),
      request: new Request(
        'https://example.test/api/cli/artifacts/abc123def4?q=report',
        { method: 'GET' },
      ),
    } as never)
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'scope-denied' },
    })
    expect(getArtifactReadbackMock).not.toHaveBeenCalled()
    expect(authorizeAgentArtifactReadMock).not.toHaveBeenCalled()
  })

  test('denies an unknown authority for DELETE before accessing artifact or project data', async () => {
    authority = {
      kind: 'unknown',
    } as unknown as CliAuthority
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4', '*': 'index.md' },
      request: new Request(
        'https://example.test/api/cli/artifacts/abc123def4?q=report',
        { method: 'DELETE' },
      ),
    } as never)
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'scope-denied' },
    })
    expect(deleteShareableMock).not.toHaveBeenCalled()
  })

  test('rejects invalid offset before opening the database', async () => {
    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      url: new URL(
        'https://artifactshare.test/api/cli/artifacts/abc123def4?offset=-1',
      ),
      request: new Request(
        'https://artifactshare.test/api/cli/artifacts/abc123def4?offset=-1',
      ),
    } as never)
    const body = (await response.json()) as {
      error: { code: string; message: string }
    }

    expect(response.status).toBe(400)
    expect(body.error.code).toBe('invalid-offset')
    expect(createDbMock).not.toHaveBeenCalled()
  })

  test('rejects invalid include values before opening the database', async () => {
    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      url: new URL(
        'https://artifactshare.test/api/cli/artifacts/abc123def4?include=owners',
      ),
      request: new Request(
        'https://artifactshare.test/api/cli/artifacts/abc123def4?include=owners',
      ),
    } as never)
    const body = (await response.json()) as {
      error: { code: string; message: string }
    }

    expect(response.status).toBe(400)
    expect(body.error.code).toBe('invalid-include')
    expect(createDbMock).not.toHaveBeenCalled()
  })

  test('returns artifact source for the authenticated user', async () => {
    getArtifactReadbackMock.mockResolvedValue({
      kind: 'ok',
      data: {
        id: 'abc123def4',
        share_url: 'https://artifactshare.test/a/abc123def4',
        version_id: 'ver123',
        versions: [
          {
            version_id: 'v1',
            label: 'Restructured',
            status: 'published',
            size_bytes: 8,
            created_at: '2026-09-01T00:00:00Z',
            published_at: null,
            is_current: true,
            creator: null,
          },
        ],
        title: 'Report',
        visibility: 'private',
        format: 'markdown',
        content: '# Report',
        size_bytes: 8,
        truncated: false,
        next_offset: null,
      },
    })

    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      url: new URL(
        'https://artifactshare.test/api/cli/artifacts/abc123def4?offset=200000&include=versions,comments',
      ),
      request: new Request(
        'https://artifactshare.test/api/cli/artifacts/abc123def4?offset=200000&include=versions,comments',
      ),
    } as never)
    const body = (await response.json()) as {
      id: string
      version_id: string
      format: string
      content: string
    }

    expect(response.status).toBe(200)
    expect(body.id).toBe('abc123def4')
    expect(body.version_id).toBe('ver123')
    expect(body).toHaveProperty('versions.0.label', 'Restructured')
    expect(body.format).toBe('markdown')
    expect(body.content).toBe('# Report')
    expect(getArtifactReadbackMock).toHaveBeenCalledWith(
      expect.anything(),
      owner,
      {
        id: 'abc123def4',
        baseUrl: 'https://artifactshare.test',
        offset: 200000,
        include: ['versions', 'comments'],
        includeSharedVersions: true,
      },
    )
  })

  test('carries DB-authorized Agent context through the final readback despite stale session workspace', async () => {
    const authorization = {
      kind: 'agent-read' as const,
      artifactId: 'abc123def4',
      viewerUserId: 'u1',
      viewerWorkspaceId: 'ws1',
    }
    authority = agentAuthority({ workspaceId: 'ws1' })
    viewer = sessionUser({
      email: 'stale@example.test',
      emailVerified: false,
      workspaceId: 'stale-workspace',
    })
    authorizeAgentArtifactReadMock.mockResolvedValue({
      kind: 'authorized',
      authorization,
    })
    getArtifactReadbackMock.mockResolvedValue({
      kind: 'ok',
      data: {
        id: 'abc123def4',
        share_url: 'https://artifactshare.test/a/abc123def4',
        version_id: 'ver123',
        title: 'Report',
        visibility: 'private',
        format: 'markdown',
        content: '# Report',
        size_bytes: 8,
        truncated: false,
        next_offset: null,
      },
    })

    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      url: new URL('https://artifactshare.test/api/cli/artifacts/abc123def4'),
      request: new Request(
        'https://artifactshare.test/api/cli/artifacts/abc123def4',
      ),
    } as never)

    expect(response.status).toBe(200)
    expect(getArtifactReadbackMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ workspaceId: 'stale-workspace' }),
      expect.objectContaining({ agentReadAuthorization: authorization }),
    )
  })

  test.each([
    ['missing-viewer', 401],
    ['denied', 404],
  ] as const)('maps Agent point-read %s to %s', async (kind, status) => {
    authority = agentAuthority({ workspaceId: 'ws1' })
    authorizeAgentArtifactReadMock.mockResolvedValue({ kind })

    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      url: new URL('https://artifactshare.test/api/cli/artifacts/abc123def4'),
      request: new Request(
        'https://artifactshare.test/api/cli/artifacts/abc123def4',
      ),
    } as never)

    expect(response.status).toBe(status)
    expect(getArtifactReadbackMock).not.toHaveBeenCalled()
  })

  test('returns not-found without leaking missing or inaccessible artifacts', async () => {
    getArtifactReadbackMock.mockResolvedValue({ kind: 'not-found' })

    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'nope' },
      url: new URL('https://artifactshare.test/api/cli/artifacts/nope'),
      request: new Request('https://artifactshare.test/api/cli/artifacts/nope'),
    } as never)
    const body = (await response.json()) as { error: { code: string } }

    expect(response.status).toBe(404)
    expect(body.error.code).toBe('not-found')
  })

  test('returns unsupported-kind for multi-file artifacts', async () => {
    getArtifactReadbackMock.mockResolvedValue({
      kind: 'unsupported-kind',
      artifactKind: 'static_site',
    })

    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'site123abc' },
      url: new URL('https://artifactshare.test/api/cli/artifacts/site123abc'),
      request: new Request(
        'https://artifactshare.test/api/cli/artifacts/site123abc',
      ),
    } as never)
    const body = (await response.json()) as { error: { code: string } }

    expect(response.status).toBe(400)
    expect(body.error.code).toBe('unsupported-kind')
  })

  test('deletes an artifact for the authenticated owner', async () => {
    deleteShareableMock.mockResolvedValue({ kind: 'ok' })

    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      request: new Request(
        'https://artifactshare.test/api/cli/artifacts/abc123def4',
        { method: 'DELETE' },
      ),
    } as never)
    const body = (await response.json()) as { id: string; deleted: boolean }

    expect(response.status).toBe(200)
    expect(body).toEqual({ id: 'abc123def4', deleted: true })
    expect(deleteShareableMock).toHaveBeenCalledWith(
      expect.anything(),
      owner,
      'abc123def4',
    )
  })

  test('returns not-found for missing or inaccessible artifact deletes', async () => {
    deleteShareableMock.mockResolvedValue({ kind: 'not-found' })

    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'nope' },
      request: new Request(
        'https://artifactshare.test/api/cli/artifacts/nope',
        {
          method: 'DELETE',
        },
      ),
    } as never)
    const body = (await response.json()) as { error: { code: string } }

    expect(response.status).toBe(404)
    expect(body.error.code).toBe('not-found')
  })

  test('maps delete storage failures', async () => {
    deleteShareableMock.mockResolvedValue({ kind: 'delete-failed' })

    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      request: new Request(
        'https://artifactshare.test/api/cli/artifacts/abc123def4',
        { method: 'DELETE' },
      ),
    } as never)
    const body = (await response.json()) as { error: { code: string } }

    expect(response.status).toBe(502)
    expect(body.error.code).toBe('delete-failed')
  })

  test('rejects unsupported methods for write requests', async () => {
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      request: new Request(
        'https://artifactshare.test/api/cli/artifacts/abc123def4',
        { method: 'PATCH' },
      ),
    } as never)

    expect(response.status).toBe(405)
    expect(deleteShareableMock).not.toHaveBeenCalled()
  })

  describe('bot read audit', () => {
    function readArtifact(
      user: SessionUser,
      audit: ReturnType<typeof securityAuditFixture>,
    ) {
      authorizeAgentArtifactReadMock.mockResolvedValue({
        kind: 'authorized',
        authorization: { viewerWorkspaceId: 'ws1' },
      })
      getArtifactReadbackMock.mockResolvedValue({
        kind: 'ok',
        data: {
          id: 'abc123def4',
          share_url: 'https://artifactshare.test/a/abc123def4',
          version_id: 'ver123',
          title: 'Report',
          visibility: 'workspace',
          format: 'markdown',
          content: '# Report',
          size_bytes: 8,
          truncated: false,
          next_offset: null,
        },
      })
      return loader({
        context: routeContext({
          user,
          cliAuthority: agentAuthority(),
          ctx: audit.ctx,
        }),
        params: { id: 'abc123def4' },
        url: new URL('https://artifactshare.test/api/cli/artifacts/abc123def4'),
        request: new Request(
          'https://artifactshare.test/api/cli/artifacts/abc123def4',
        ),
      } as never)
    }

    test('records who read which artifact when a bot reads it', async () => {
      const audit = securityAuditFixture()
      createDbMock.mockReturnValue(audit.db)

      const response = await readArtifact(botSessionUser(), audit)

      expect(response.status).toBe(200)
      expect(await audit.records()).toEqual([
        {
          workspace_id: 'ws1',
          actor_type: 'bot',
          actor_id: 'bot1',
          client_type: 'cli_family',
          client_id: 'family-1',
          subject_type: 'shareable',
          subject_id: 'abc123def4',
          action: 'artifact.read',
        },
      ])
    })

    test('records nothing when a person reads through an agent token', async () => {
      const audit = securityAuditFixture()
      createDbMock.mockReturnValue(audit.db)

      const response = await readArtifact(owner, audit)

      expect(response.status).toBe(200)
      expect(await audit.records()).toEqual([])
    })

    test('still returns the artifact when the audit table is gone', async () => {
      const audit = securityAuditFixture()
      createDbMock.mockReturnValue(audit.db)
      await audit.breakAuditTable()

      const response = await readArtifact(botSessionUser(), audit)

      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ id: 'abc123def4' })
      await audit.settled()
    })

    test('still returns the artifact when the audit write cannot start', async () => {
      const audit = securityAuditFixture()

      const response = await readArtifact(botSessionUser(), audit)

      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ id: 'abc123def4' })
      await audit.settled()
    })
  })
})
