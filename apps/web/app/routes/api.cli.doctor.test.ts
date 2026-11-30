import type { CliAuthority } from '~/lib/cli-authority-policy'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const requireUserApiWithBearerMiddlewareMock = vi.hoisted(() => vi.fn())
const requireUserMock = vi.hoisted(() => vi.fn())
const getCliAuthorityMock = vi.hoisted(() => vi.fn())
const checkUploadAccessMock = vi.hoisted(() => vi.fn())
const createDbMock = vi.hoisted(() => vi.fn())
const isAgentPublishableDestinationMock = vi.hoisted(() => vi.fn())
vi.mock('~/modules/access', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/modules/access')>()),
  isAgentPublishableDestination: isAgentPublishableDestinationMock,
}))

vi.mock('~/middleware/auth', () => ({
  requireUserApiWithBearerMiddleware: requireUserApiWithBearerMiddlewareMock,
}))
vi.mock('~/middleware/context', () => ({
  requireUser: requireUserMock,
  getCliAuthority: getCliAuthorityMock,
}))
vi.mock('~/services/db.server', () => ({
  createDb: createDbMock,
  withDb: (fn: (db: unknown) => unknown) => fn(createDbMock()),
}))
vi.mock('~/services/upload/upload-access.server', () => ({
  checkUploadAccess: checkUploadAccessMock,
}))

import { loader } from './api.cli.doctor'

describe('/api/cli/doctor', () => {
  beforeEach(() => {
    isAgentPublishableDestinationMock.mockReset().mockResolvedValue(true)
    requireUserApiWithBearerMiddlewareMock.mockReset()
    requireUserMock.mockReset()
    getCliAuthorityMock.mockReset()
    checkUploadAccessMock.mockReset()
    createDbMock.mockReturnValue({
      destroy: vi.fn().mockResolvedValue(undefined),
    })
    requireUserMock.mockReturnValue({
      id: 'u1',
      email: 'owner@example.com',
      workspaceId: 'ws1',
      hd: 'example.com',
    })
    getCliAuthorityMock.mockReturnValue({ kind: 'unrestricted' })
  })

  test.each([
    ['personal', null, null, false],
    ['hosted domain', 'example.com', null, true],
    ['claimed domain', 'example.com', null, true],
    ['tenant only', null, 'ws1', true],
  ])(
    'reports workspace capability for %s',
    async (_name, hd, msTenantId, available) => {
      requireUserMock.mockReturnValue({
        id: 'u1',
        email: 'user@example.com',
        workspaceId: 'ws1',
        hd,
        msTenantId,
      })
      checkUploadAccessMock.mockResolvedValue({ kind: 'allowed' })
      const response = await loader({ context: new Map() } as never)
      const body = (await response.json()) as {
        workspace: {
          id: string
          hosted_domain: string | null
          visibility_available: boolean
        }
      }
      expect(body.workspace).toEqual({
        id: 'ws1',
        hosted_domain: hd,
        visibility_available: available,
      })
      expect(body.workspace).not.toHaveProperty('msTenantId')
    },
  )

  test('denies an unknown authority for GET before accessing artifact or project data', async () => {
    getCliAuthorityMock.mockReturnValue({
      kind: 'unknown',
    } as unknown as CliAuthority)
    const response = await loader({
      context: new Map(),
      params: {},
      request: new Request('https://example.test/api/cli/doctor', {
        method: 'GET',
      }),
    } as never)
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'scope-denied' },
    })
    expect(checkUploadAccessMock).not.toHaveBeenCalled()
  })

  test('reports bot approvals additively and lists only projects it can still publish to', async () => {
    checkUploadAccessMock.mockResolvedValue({ kind: 'allowed' })
    isAgentPublishableDestinationMock.mockImplementation(
      async (_db, _user, _authority, projectId) => projectId === 'a',
    )
    getCliAuthorityMock.mockReturnValue({
      kind: 'agent',
      projectId: 'a',
      ordinaryBot: true,
      approvedProjects: [
        { id: 'a', name: 'A' },
        { id: 'b', name: 'B' },
      ],
    })
    const response = await loader({ context: new Map() } as never)
    expect(
      ((await response.json()) as { auth: { authority: unknown } }).auth
        .authority,
    ).toEqual({
      preset: 'agent',
      project_id: 'a',
      approved_project_ids: ['a', 'b'],
      publishable_project_ids: ['a'],
    })
  })

  test('reports the project selected by an agent credential', async () => {
    checkUploadAccessMock.mockResolvedValue({ kind: 'allowed' })
    getCliAuthorityMock.mockReturnValue({
      kind: 'agent',
      projectId: 'prj-agent',
    })

    const response = await loader({ context: new Map() } as never)
    const body = (await response.json()) as {
      auth: {
        authority: { preset: string; project_id: string | null }
      }
    }

    expect(body.auth.authority).toEqual({
      preset: 'agent',
      project_id: 'prj-agent',
    })
  })

  test('returns upload ok when publish is allowed', async () => {
    checkUploadAccessMock.mockResolvedValue({ kind: 'allowed' })

    const response = await loader({ context: new Map() } as never)
    const body = (await response.json()) as {
      auth: { ok: boolean }
      upload: { ok: boolean }
      user: { email: string }
    }

    expect(response.status).toBe(200)
    expect(body.auth.ok).toBe(true)
    expect(body.upload.ok).toBe(true)
    expect(body.user.email).toBe('owner@example.com')
  })

  test('returns self-upload disabled diagnostic without throwing', async () => {
    checkUploadAccessMock.mockResolvedValue({ kind: 'self-upload-disabled' })

    const response = await loader({ context: new Map() } as never)
    const body = (await response.json()) as {
      upload: { ok: boolean; code: string }
    }

    expect(response.status).toBe(200)
    expect(body.upload.ok).toBe(false)
    expect(body.upload.code).toBe('self-upload-disabled')
  })
})
