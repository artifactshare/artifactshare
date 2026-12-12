import type { SessionUser } from '~/lib/user'
import { sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({
  env: { APP_ENV: 'development' },
}))

const requireUserApiWithBearerMiddlewareMock = vi.hoisted(() => vi.fn())
const createDbMock = vi.hoisted(() => vi.fn())
const moveShareableContainerMock = vi.hoisted(() => vi.fn())

vi.mock('~/middleware/auth', () => ({
  requireUserApiWithBearerMiddleware: requireUserApiWithBearerMiddlewareMock,
}))
vi.mock('~/services/db.server', () => ({
  createDb: createDbMock,
  withDb: (fn: (db: unknown) => unknown) => fn(createDbMock()),
}))
vi.mock('~/modules/organize', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/modules/organize')>()),
  moveShareableContainer: moveShareableContainerMock,
}))

import { action } from './api.cli.shareables.$id.move'

let viewer: SessionUser = sessionUser()
let authority: CliAuthority | null = null

describe('/api/cli/shareables/:id/move', () => {
  beforeEach(() => {
    authority = null
    requireUserApiWithBearerMiddlewareMock.mockReset()
    createDbMock.mockReset()
    moveShareableContainerMock.mockReset()
    createDbMock.mockReturnValue({})
    viewer = sessionUser({
      id: 'u1',
      email: 'owner@example.com',
      workspaceId: 'ws1',
      hd: 'example.com',
    })
    moveShareableContainerMock.mockResolvedValue({
      kind: 'ok',
      containerId: 'prj1',
      containerName: 'Launch',
      visibility: 'project',
      projectAudienceMayChange: true,
      audience: { kind: 'unchanged' },
    })
  })

  test('real move service keeps unknown and unauthorized destinations indistinguishable', async () => {
    const fixture = createMigratedInMemoryDb()
    const actual =
      await vi.importActual<typeof import('~/modules/organize')>(
        '~/modules/organize',
      )
    moveShareableContainerMock.mockImplementation(actual.moveShareableContainer)
    createDbMock.mockReturnValue(fixture.db)
    fixture.sqlite.exec(`
      INSERT INTO workspaces (id, name, created_at) VALUES ('ws1', 'Workspace', '2026-01-01');
      INSERT INTO users (id, email, name, workspace_id, created_at, updated_at) VALUES ('u1', 'owner@example.com', 'Owner', 'ws1', '2026-01-01', '2026-01-01'), ('other', 'other@example.com', 'Other', 'ws1', '2026-01-01', '2026-01-01');
      INSERT INTO artifact_containers (id, workspace_id, kind, created_by_id, name, base_visibility, created_at, updated_at) VALUES ('private', 'ws1', 'project', 'other', 'Private', 'private', '2026-01-01', '2026-01-01');
      INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, container_id, created_at, updated_at) VALUES ('abc123def4', 'ws1', 'u1', 'Report', 'html_page', 'private', 'private', '2026-01-01', '2026-01-01');
    `)
    try {
      const before = fixture.sqlite.prepare('SELECT * FROM shareables').all()
      const bodies = []
      for (const id of ['missing', 'private']) {
        const response = await action({
          context: routeContext({ user: viewer, cliAuthority: authority }),
          params: { id: 'abc123def4' },
          request: new Request(
            'https://example.com/api/cli/shareables/abc123def4/move',
            {
              method: 'POST',
              body: JSON.stringify({ destination: { project_id: id } }),
            },
          ),
        } as never)
        expect(response.status).toBe(400)
        bodies.push(await response.json())
        expect(
          fixture.sqlite.prepare('SELECT * FROM shareables').all(),
        ).toEqual(before)
      }
      expect(bodies[0]).toEqual(bodies[1])
      expect(bodies[0]).toMatchObject({
        error: { code: 'invalid-destination' },
      })
    } finally {
      await fixture.db.destroy()
    }
  })

  test.each([
    [
      'adopts a members-only project audience',
      'private',
      {},
      {
        visibility: 'project',
        audience: { kind: 'adopted_project', from: 'private' },
      },
    ],
    [
      'keeps private with keep_visibility',
      'private',
      { keep_visibility: true },
      {
        visibility: 'private',
        audience: { kind: 'kept_private', reason: 'requested' },
      },
    ],
    [
      'keeps private in an everyone project with a hint',
      'workspace',
      {},
      {
        visibility: 'private',
        audience: {
          kind: 'kept_private',
          reason: 'workspace_project',
          hint: 'The destination project is open to everyone in the workspace, so the artifact stayed private. To share it with the project members, run: npx --yes @artifactshare/cli edit abc123def4 --visibility project',
        },
      },
    ],
  ])('real move %s', async (_name, base, extra, share) => {
    const fixture = createMigratedInMemoryDb()
    const actual =
      await vi.importActual<typeof import('~/modules/organize')>(
        '~/modules/organize',
      )
    moveShareableContainerMock.mockImplementation(actual.moveShareableContainer)
    createDbMock.mockReturnValue(fixture.db)
    fixture.sqlite.exec(`
      INSERT INTO workspaces (id, name, created_at) VALUES ('ws1', 'Workspace', '2026-01-01');
      INSERT INTO users (id, email, name, workspace_id, created_at, updated_at) VALUES ('u1', 'owner@example.com', 'Owner', 'ws1', '2026-01-01', '2026-01-01');
      INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at) VALUES ('home', 'ws1', 'inbox', 'u1', 'u1', 'Home', '2026-01-01', '2026-01-01');
      INSERT INTO artifact_containers (id, workspace_id, kind, created_by_id, name, base_visibility, created_at, updated_at) VALUES ('prj1', 'ws1', 'project', 'u1', 'Launch', '${base}', '2026-01-01', '2026-01-01');
      INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, container_id, created_at, updated_at) VALUES ('abc123def4', 'ws1', 'u1', 'Report', 'html_page', 'private', 'home', '2026-01-01', '2026-01-01');
    `)
    try {
      const response = await action({
        context: routeContext({ user: viewer, cliAuthority: authority }),
        params: { id: 'abc123def4' },
        request: new Request(
          'https://artifactshare.test/api/cli/shareables/abc123def4/move',
          {
            method: 'POST',
            body: JSON.stringify({
              destination: { project_id: 'prj1' },
              ...extra,
            }),
          },
        ),
      } as never)
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ share })
    } finally {
      await fixture.db.destroy()
    }
  })

  test('moves a shareable into a project for the authenticated user', async () => {
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      request: new Request(
        'https://artifactshare.test/api/cli/shareables/abc123def4/move',
        {
          method: 'POST',
          body: JSON.stringify({ destination: { project_id: 'prj1' } }),
        },
      ),
    } as never)
    const body = (await response.json()) as {
      destination: { type: string; project_id: string }
      share: { visibility: string; project_audience_may_change: boolean }
    }

    expect(response.status).toBe(200)
    expect(moveShareableContainerMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ id: 'u1', workspaceId: 'ws1' }),
      'abc123def4',
      { type: 'project', projectId: 'prj1' },
      null,
      { keepVisibility: false },
    )
    expect(body.destination).toEqual({ type: 'project', project_id: 'prj1' })
    expect(body.share).toEqual({
      visibility: 'project',
      project_audience_may_change: true,
      audience: { kind: 'unchanged' },
    })
  })

  test('moves a shareable home', async () => {
    moveShareableContainerMock.mockResolvedValue({
      kind: 'ok',
      containerId: 'inbox-owner',
      containerName: 'Unsorted',
      visibility: 'private',
      projectAudienceMayChange: false,
      audience: { kind: 'unchanged' },
    })

    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      request: new Request(
        'https://artifactshare.test/api/cli/shareables/abc123def4/move',
        { method: 'POST', body: JSON.stringify({ destination: 'home' }) },
      ),
    } as never)
    const body = (await response.json()) as {
      destination: { type: string; project_id: string | null }
      share: { visibility: string }
    }

    expect(response.status).toBe(200)
    expect(moveShareableContainerMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      'abc123def4',
      { type: 'inbox' },
      null,
      { keepVisibility: false },
    )
    expect(body.destination).toEqual({ type: 'home', project_id: null })
    expect(body.share.visibility).toBe('private')
  })

  test('returns not-found without leaking inaccessible shareables', async () => {
    moveShareableContainerMock.mockResolvedValue({ kind: 'not-found' })

    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'missing' },
      request: new Request(
        'https://artifactshare.test/api/cli/shareables/missing/move',
        { method: 'POST', body: JSON.stringify({ destination: 'home' }) },
      ),
    } as never)
    const body = (await response.json()) as { error: { code: string } }

    expect(response.status).toBe(404)
    expect(body.error.code).toBe('not-found')
  })

  test('returns invalid-destination for bad destination input', async () => {
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'abc123def4' },
      request: new Request(
        'https://artifactshare.test/api/cli/shareables/abc123def4/move',
        { method: 'POST', body: JSON.stringify({ destination: null }) },
      ),
    } as never)
    const body = (await response.json()) as { error: { code: string } }

    expect(response.status).toBe(400)
    expect(body.error.code).toBe('invalid-destination')
    expect(moveShareableContainerMock).not.toHaveBeenCalled()
  })
})
