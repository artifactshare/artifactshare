import type { SessionUser } from '~/lib/user'
import { sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { beforeEach, describe, expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ env: {} }))

const requireUserApiWithBearerMiddlewareMock = vi.hoisted(() => vi.fn())
const createDbMock = vi.hoisted(() => vi.fn())
const editProjectContainerSettingsMock = vi.hoisted(() => vi.fn())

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
    editProjectContainerSettings: editProjectContainerSettingsMock,
  }
})

import { action } from './api.cli.projects.$id'

const activeProject = {
  id: 'prj1',
  name: 'Launch',
  description: 'Before',
  baseVisibility: 'workspace',
  fileCount: 3,
  archivedAt: null,
}

let viewer: SessionUser = sessionUser()
let authority: CliAuthority | null = null

describe('/api/cli/projects/:id', () => {
  beforeEach(() => {
    authority = null
    createDbMock.mockReset()
    editProjectContainerSettingsMock.mockReset()
    createDbMock.mockReturnValue({})
    viewer = sessionUser({
      id: 'u1',
      email: 'owner@example.com',
      workspaceId: 'ws1',
      hd: 'example.com',
    })
    editProjectContainerSettingsMock.mockResolvedValue({
      kind: 'ok',
      project: activeProject,
      audience: ['viewer@example.com'],
    })
  })

  test('denies an unknown authority for POST before accessing artifact or project data', async () => {
    authority = {
      kind: 'unknown',
    } as unknown as CliAuthority
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'prj1' },
      request: new Request('https://example.test/api/cli/projects/prj1', {
        method: 'POST',
        body: JSON.stringify({ name: 'Project' }),
        headers: { 'content-type': 'application/json' },
      }),
    } as never)
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'scope-denied' },
    })
    expect(editProjectContainerSettingsMock).not.toHaveBeenCalled()
  })

  test('updates metadata and audience for the authenticated workspace', async () => {
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'prj1' },
      request: new Request('https://artifactshare.test/api/cli/projects/prj1', {
        method: 'POST',
        body: JSON.stringify({
          name: ' Launch review ',
          description: '',
          base_visibility: 'private',
          add_emails: ['viewer@example.com'],
          remove_emails: ['old@example.com'],
        }),
      }),
    } as never)
    const body = (await response.json()) as {
      project: { id: string; base_visibility: string; archived: boolean }
      audience: string[]
    }

    expect(response.status).toBe(200)
    expect(editProjectContainerSettingsMock).toHaveBeenCalledWith(
      expect.anything(),
      'ws1',
      'prj1',
      viewer,
      {
        name: ' Launch review ',
        description: '',
        baseVisibility: 'private',
        addEmails: ['viewer@example.com'],
        removeEmails: ['old@example.com'],
      },
    )
    expect(body.project).toMatchObject({
      id: 'prj1',
      base_visibility: 'workspace',
      archived: false,
    })
    expect(body.audience).toEqual(['viewer@example.com'])
  })

  test('passes who can post in a workspace project and returns it', async () => {
    editProjectContainerSettingsMock.mockResolvedValue({
      kind: 'ok',
      project: { ...activeProject, workspaceDefaultRole: 'viewer' },
      audience: [],
    })
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'prj1' },
      request: new Request('https://artifactshare.test/api/cli/projects/prj1', {
        method: 'POST',
        body: JSON.stringify({ workspace_default_role: 'viewer' }),
      }),
    } as never)

    expect(response.status).toBe(200)
    expect(editProjectContainerSettingsMock).toHaveBeenCalledWith(
      expect.anything(),
      'ws1',
      'prj1',
      viewer,
      { workspaceDefaultRole: 'viewer' },
    )
    await expect(response.json()).resolves.toMatchObject({
      project: {
        base_visibility: 'workspace',
        workspace_default_role: 'viewer',
      },
    })
  })

  test('rejects a workspace default role other than viewer or contributor', async () => {
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'prj1' },
      request: new Request('https://artifactshare.test/api/cli/projects/prj1', {
        method: 'POST',
        body: JSON.stringify({ workspace_default_role: 'manager' }),
      }),
    } as never)

    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: {
        code: 'validation-failed',
        message: 'Workspace default role must be viewer or contributor.',
      },
    })
    expect(editProjectContainerSettingsMock).not.toHaveBeenCalled()
  })

  test('refuses metadata edits on archived projects without unarchiving', async () => {
    editProjectContainerSettingsMock.mockResolvedValue({
      kind: 'project-archived',
    })

    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'prj1' },
      request: new Request('https://artifactshare.test/api/cli/projects/prj1', {
        method: 'POST',
        body: JSON.stringify({ name: 'Nope' }),
      }),
    } as never)
    const body = (await response.json()) as { error: { code: string } }

    expect(response.status).toBe(409)
    expect(body.error.code).toBe('project-archived')
  })

  test('rejects a duplicate active project name', async () => {
    editProjectContainerSettingsMock.mockResolvedValue({
      kind: 'project-name-conflict',
    })

    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'prj1' },
      request: new Request('https://artifactshare.test/api/cli/projects/prj1', {
        method: 'POST',
        body: JSON.stringify({ name: 'Existing project' }),
      }),
    } as never)
    const body = (await response.json()) as { error: { code: string } }

    expect(response.status).toBe(409)
    expect(body.error.code).toBe('project-name-conflict')
  })

  test('unarchives before applying edits', async () => {
    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'prj1' },
      request: new Request('https://artifactshare.test/api/cli/projects/prj1', {
        method: 'POST',
        body: JSON.stringify({ archived: false, name: 'Restored' }),
      }),
    } as never)

    expect(response.status).toBe(200)
    expect(editProjectContainerSettingsMock).toHaveBeenCalledWith(
      expect.anything(),
      'ws1',
      'prj1',
      expect.objectContaining({ id: 'u1' }),
      expect.objectContaining({ archived: false, name: 'Restored' }),
    )
  })

  test('archives after edits and returns archived state', async () => {
    editProjectContainerSettingsMock.mockResolvedValue({
      kind: 'ok',
      project: {
        ...activeProject,
        archivedAt: '2026-06-02T00:00:00.000Z',
      },
      audience: ['viewer@example.com'],
    })

    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'prj1' },
      request: new Request('https://artifactshare.test/api/cli/projects/prj1', {
        method: 'POST',
        body: JSON.stringify({ archived: true }),
      }),
    } as never)
    const body = (await response.json()) as {
      project: { archived: boolean }
    }

    expect(response.status).toBe(200)
    expect(body.project.archived).toBe(true)
  })

  test('maps audience limit failures', async () => {
    editProjectContainerSettingsMock.mockResolvedValue({
      kind: 'too-many-grants',
    })

    const response = await action({
      context: routeContext({ user: viewer, cliAuthority: authority }),
      params: { id: 'prj1' },
      request: new Request('https://artifactshare.test/api/cli/projects/prj1', {
        method: 'POST',
        body: JSON.stringify({ add_emails: ['new@example.com'] }),
      }),
    } as never)
    const body = (await response.json()) as { error: { code: string } }

    expect(response.status).toBe(400)
    expect(body.error.code).toBe('too-many-grants')
  })
})
