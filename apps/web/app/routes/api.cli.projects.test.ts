import type { SessionUser } from '~/lib/user'
import { agentAuthority, sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const isAgentPublishableDestinationMock = vi.hoisted(() =>
  vi.fn(async () => true),
)
vi.mock('~/modules/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/modules/access')>()),
  isAgentPublishableDestination: isAgentPublishableDestinationMock,
}))

const requireUserApiWithBearerMiddlewareMock = vi.hoisted(() => vi.fn())
const createDbMock = vi.hoisted(() => vi.fn())
const checkUploadAccessMock = vi.hoisted(() => vi.fn())
const createProjectContainerMock = vi.hoisted(() => vi.fn())
const listPlacementProjectsMock = vi.hoisted(() => vi.fn())

vi.mock('cloudflare:workers', () => ({ env: {} }))
vi.mock('~/middleware/auth', () => ({
  requireUserApiWithBearerMiddleware: requireUserApiWithBearerMiddlewareMock,
}))
vi.mock('~/services/db.server', () => ({
  createDb: createDbMock,
  withDb: (fn: (db: unknown) => unknown) => fn(createDbMock()),
}))
vi.mock('~/services/project/project-lifecycle.server', async () => {
  const actual = await vi.importActual<
    typeof import('~/services/project/project-lifecycle.server')
  >('~/services/project/project-lifecycle.server')
  return {
    ...actual,
    createProjectContainer: createProjectContainerMock,
  }
})
vi.mock('~/services/project/project-placement.server', async () => {
  const actual = await vi.importActual<
    typeof import('~/services/project/project-placement.server')
  >('~/services/project/project-placement.server')
  return {
    ...actual,
    listPlacementProjects: listPlacementProjectsMock,
  }
})
vi.mock('~/services/upload/upload-access.server', () => ({
  checkUploadAccess: checkUploadAccessMock,
}))

import { action, loader } from './api.cli.projects'

let viewer: SessionUser = sessionUser()
let authority: CliAuthority | null = null

describe('/api/cli/projects', () => {
  beforeEach(() => {
    isAgentPublishableDestinationMock.mockReset().mockResolvedValue(true)
    authority = null
    createDbMock.mockReset()
    checkUploadAccessMock.mockReset()
    createProjectContainerMock.mockReset()
    listPlacementProjectsMock.mockReset()
    createDbMock.mockReturnValue({})
    checkUploadAccessMock.mockResolvedValue({ kind: 'allowed' })
    createProjectContainerMock.mockResolvedValue({ kind: 'ok', id: 'prj_new' })
    viewer = sessionUser({
      id: 'u1',
      email: 'owner@example.com',
      workspaceId: 'ws1',
      hd: 'example.com',
    })
  })

  test('lists live bot approvals primary first with restricted metadata', async () => {
    authority = agentAuthority({
      projectId: 'b',
      ordinaryBot: true,
      approvedProjects: [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B' },
        { id: 'c', name: 'C' },
      ],
    })
    isAgentPublishableDestinationMock
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false)
    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
    } as never)
    expect(((await response.json()) as { projects: unknown }).projects).toEqual(
      ['b', 'a'].map((id) => ({
        id,
        name: id.toUpperCase(),
        description: null,
        base_visibility: 'restricted',
        file_count: null,
        updated_at: null,
      })),
    )
    expect(listPlacementProjectsMock).not.toHaveBeenCalled()
  })

  test('denies an unknown authority for GET before accessing artifact or project data', async () => {
    authority = {
      kind: 'unknown',
    } as unknown as CliAuthority
    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: {},
      request: new Request('https://example.test/api/cli/projects', {
        method: 'GET',
      }),
    } as never)
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'scope-denied' },
    })
    expect(listPlacementProjectsMock).not.toHaveBeenCalled()
  })

  test('denies an unknown authority for POST before accessing artifact or project data', async () => {
    authority = {
      kind: 'unknown',
    } as unknown as CliAuthority
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: {},
      request: new Request('https://example.test/api/cli/projects', {
        method: 'POST',
        body: JSON.stringify({ name: 'Project' }),
        headers: { 'content-type': 'application/json' },
      }),
    } as never)
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'scope-denied' },
    })
    expect(createProjectContainerMock).not.toHaveBeenCalled()
  })

  test('returns the placement-authorized workspace projects', async () => {
    listPlacementProjectsMock.mockResolvedValue([
      {
        id: 'prj1',
        name: 'Launch review',
        description: null,
        baseVisibility: 'workspace',
        fileCount: 3,
        updatedAt: '2026-06-09T00:00:00.000Z',
      },
    ])

    const response = await loader({
      context: routeContext({ user: viewer, cliAuthority: authority }),
    } as never)
    const body = (await response.json()) as { projects: unknown[] }

    expect(listPlacementProjectsMock).toHaveBeenCalledWith(
      expect.anything(),
      'ws1',
      expect.objectContaining({ id: 'u1', email: 'owner@example.com' }),
    )
    expect(body.projects).toEqual([
      {
        id: 'prj1',
        name: 'Launch review',
        description: null,
        base_visibility: 'workspace',
        file_count: 3,
        updated_at: '2026-06-09T00:00:00.000Z',
      },
    ])
  })

  test('creates a project for the authenticated workspace', async () => {
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      request: new Request('https://artifactshare.test/api/cli/projects', {
        method: 'POST',
        body: JSON.stringify({
          name: ' Client reports ',
          description: ' Weekly ',
          base_visibility: 'private',
        }),
      }),
    } as never)
    const body = (await response.json()) as {
      project: {
        id: string
        name: string
        description: string
        base_visibility: string
      }
    }

    expect(response.status).toBe(200)
    expect(checkUploadAccessMock).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'u1', workspaceId: 'ws1' }),
    )
    expect(createProjectContainerMock).toHaveBeenCalledWith(
      expect.anything(),
      'ws1',
      'u1',
      {
        name: 'Client reports',
        description: 'Weekly',
        baseVisibility: 'private',
      },
    )
    expect(body.project).toEqual({
      id: 'prj_new',
      name: 'Client reports',
      description: 'Weekly',
      base_visibility: 'private',
    })
  })

  test.each([null, 42, false, {}, []])(
    'creates a project with null description for %j',
    async (description) => {
      const response = await action({
        context: routeContext({ user: viewer, cliAuthority: authority }),
        request: new Request('https://artifactshare.test/api/cli/projects', {
          method: 'POST',
          body: JSON.stringify({ name: 'Reports', description }),
        }),
      } as never)
      expect(response.status).toBe(200)
      await expect(response.json()).resolves.toMatchObject({
        project: { name: 'Reports', description: null },
      })
      expect(createProjectContainerMock).toHaveBeenCalledWith(
        expect.anything(),
        'ws1',
        'u1',
        expect.objectContaining({ description: null }),
      )
    },
  )

  test('rejects project creation when self-upload is disabled', async () => {
    checkUploadAccessMock.mockResolvedValue({ kind: 'self-upload-disabled' })

    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      request: new Request('https://artifactshare.test/api/cli/projects', {
        method: 'POST',
        body: JSON.stringify({ name: 'Blocked project' }),
      }),
    } as never)
    const body = (await response.json()) as { error: { code: string } }

    expect(response.status).toBe(403)
    expect(body.error.code).toBe('self-upload-disabled')
    expect(createDbMock).not.toHaveBeenCalled()
    expect(createProjectContainerMock).not.toHaveBeenCalled()
  })

  test('rejects missing names before creating a project', async () => {
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      request: new Request('https://artifactshare.test/api/cli/projects', {
        method: 'POST',
        body: JSON.stringify({ name: '' }),
      }),
    } as never)
    const body = (await response.json()) as { error: { code: string } }

    expect(response.status).toBe(400)
    expect(body.error.code).toBe('validation-failed')
    expect(createProjectContainerMock).not.toHaveBeenCalled()
  })

  test('rejects invalid base visibility before creating a project', async () => {
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      request: new Request('https://artifactshare.test/api/cli/projects', {
        method: 'POST',
        body: JSON.stringify({ name: 'Client', base_visibility: 'public' }),
      }),
    } as never)
    const body = (await response.json()) as { error: { code: string } }

    expect(response.status).toBe(400)
    expect(body.error.code).toBe('validation-failed')
    expect(createProjectContainerMock).not.toHaveBeenCalled()
  })

  test('rejects a duplicate active project name', async () => {
    createProjectContainerMock.mockResolvedValue({
      kind: 'project-name-conflict',
    })

    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      request: new Request('https://artifactshare.test/api/cli/projects', {
        method: 'POST',
        body: JSON.stringify({ name: 'Existing project' }),
      }),
    } as never)
    const body = (await response.json()) as { error: { code: string } }

    expect(response.status).toBe(409)
    expect(body.error.code).toBe('project-name-conflict')
  })

  test('rejects project creation when the workspace plan limit is reached', async () => {
    createProjectContainerMock.mockResolvedValue({
      kind: 'project-limit-reached',
      limit: 5,
    })

    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      request: new Request('https://artifactshare.test/api/cli/projects', {
        method: 'POST',
        body: JSON.stringify({ name: 'Overflow' }),
      }),
    } as never)
    const body = (await response.json()) as {
      error: { code: string; message: string }
    }

    expect(response.status).toBe(403)
    expect(body.error.code).toBe('project-limit-reached')
    expect(body.error.message).toContain('5 projects')
    expect(body.error.message).toContain('/settings/billing')
  })
})
