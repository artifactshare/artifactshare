import { RouterContextProvider } from 'react-router'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const requireUserApiWithBearerMiddlewareMock = vi.hoisted(() => vi.fn())
const requireUserMock = vi.hoisted(() => vi.fn())
const getCliAuthorityMock = vi.hoisted(() => vi.fn())
const createDbMock = vi.hoisted(() => vi.fn())
vi.mock('cloudflare:workers', () => ({
  env: { WORKSPACE_SEARCH_INDEX: { getByName: vi.fn() } },
}))
const searchCliArtifactsMock = vi.hoisted(() => vi.fn())
const listCliArtifactsMock = vi.hoisted(() => vi.fn())
const listAgentReadableArtifactsMock = vi.hoisted(() => vi.fn())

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
vi.mock('~/services/cli/cli-artifacts.server', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('~/services/cli/cli-artifacts.server')
  >()),
  searchCliArtifacts: searchCliArtifactsMock,
  listCliArtifacts: listCliArtifactsMock,
  listAgentReadableArtifacts: listAgentReadableArtifactsMock,
}))

import { loader } from './api.cli.artifacts'

describe('/api/cli/artifacts', () => {
  beforeEach(() => {
    requireUserApiWithBearerMiddlewareMock.mockReset()
    requireUserMock.mockReset()
    getCliAuthorityMock.mockReset()
    getCliAuthorityMock.mockReturnValue(null)
    createDbMock.mockReset()
    searchCliArtifactsMock.mockReset()
    listCliArtifactsMock.mockReset()
    listAgentReadableArtifactsMock.mockReset()
    createDbMock.mockReturnValue({
      destroy: vi.fn().mockResolvedValue(undefined),
    })
    requireUserMock.mockReturnValue({
      id: 'u1',
      email: 'owner@example.com',
      workspaceId: 'ws1',
      hd: 'example.com',
    })
  })

  test('denies an unknown authority for GET before accessing artifact or project data', async () => {
    getCliAuthorityMock.mockReturnValue({
      kind: 'unknown',
    } as unknown as CliAuthority)
    const response = await loader({
      context: new Map(),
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
    expect(listCliArtifactsMock).not.toHaveBeenCalled()
    expect(listAgentReadableArtifactsMock).not.toHaveBeenCalled()
  })

  test.each(['publisher', 'bridge', 'bootstrap'])(
    'denies %s search before data access',
    async (kind) => {
      getCliAuthorityMock.mockReturnValue({ kind })
      const response = await loader({
        context: new RouterContextProvider(),
        url: new URL('https://example.test/api/cli/artifacts'),
        pattern: '/api/cli/artifacts',
        params: {},
        request: new Request('https://example.test/api/cli/artifacts?q=body'),
      })
      expect(response.status).toBe(403)
      expect(createDbMock).not.toHaveBeenCalled()
      expect(searchCliArtifactsMock).not.toHaveBeenCalled()
    },
  )

  test.each([
    'q=body&query=',
    'q=body&query=title',
    'owner_user_ids=u1&query=title',
  ])('rejects mixed search and legacy mode: %s', async (query) => {
    const response = await loader({
      context: new RouterContextProvider(),
      url: new URL('https://example.test/api/cli/artifacts'),
      pattern: '/api/cli/artifacts',
      params: {},
      request: new Request(`https://example.test/api/cli/artifacts?${query}`),
    })
    expect(response.status).toBe(400)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'validation_failed' },
    })
    expect(createDbMock).not.toHaveBeenCalled()
  })

  test('returns recoverable capacity errors instead of empty success', async () => {
    searchCliArtifactsMock.mockResolvedValue({ kind: 'capacity-exceeded' })
    const response = await loader({
      context: new RouterContextProvider(),
      url: new URL('https://example.test/api/cli/artifacts'),
      pattern: '/api/cli/artifacts',
      params: {},
      request: new Request('https://example.test/api/cli/artifacts?q=body'),
    })
    expect(response.status).toBe(503)
    expect(await response.json()).toMatchObject({
      error: {
        code: 'search_capacity_exceeded',
        message:
          'Search capacity exceeded. Narrow the query or filters and search again.',
      },
    })
  })

  test('daily refusal returns exact retry metadata and private HTTP 429', async () => {
    const { SearchDailyLimitError } =
      await import('~/services/search/search-quota.server')
    searchCliArtifactsMock.mockResolvedValue({
      kind: 'daily-limit',
      limit: new SearchDailyLimitError('2026-11-20T23:59:00.000Z'),
    })
    const response = await loader({
      context: new RouterContextProvider(),
      url: new URL('https://example.test/api/cli/artifacts'),
      pattern: '/api/cli/artifacts',
      params: {},
      request: new Request('https://example.test/api/cli/artifacts?q=body'),
    })
    expect(response.status).toBe(429)
    expect(response.headers.get('Retry-After')).toBe('60')
    expect(response.headers.get('Cache-Control')).toBe('private, no-store')
    expect(await response.json()).toMatchObject({
      error: {
        code: 'search_daily_limit_exceeded',
        retry_at: '2026-11-21T00:00:00.000Z',
        details: {
          retry_at: '2026-11-21T00:00:00.000Z',
          retry_after_seconds: 60,
        },
      },
    })
  })

  test('dispatches full-text filters and preserves successful empty guidance', async () => {
    const data = {
      artifacts: [],
      limit: 50,
      has_more: false,
      next_cursor: null,
      total: { value: 0, relation: 'eq' },
      search_hint:
        'Rephrase the query and search again before concluding that nothing exists.',
    }
    searchCliArtifactsMock.mockResolvedValue({ kind: 'ok', data })
    const response = await loader({
      context: new RouterContextProvider(),
      url: new URL('https://example.test/api/cli/artifacts'),
      pattern: '/api/cli/artifacts',
      params: {},
      request: new Request(
        'https://example.test/api/cli/artifacts?q=body&owner_user_ids=u2&owner_user_ids=u1&date_field=updated&days=7',
      ),
    })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual(data)
    expect(searchCliArtifactsMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(Function),
      expect.anything(),
      expect.objectContaining({
        q: 'body',
        owner_user_ids: ['u1', 'u2'],
        date_field: 'updated',
        days: '7',
        source: 'cli',
      }),
    )
    expect(listCliArtifactsMock).not.toHaveBeenCalled()
  })

  test.each([false, true])(
    'passes resolved agent authority to search (ordinaryBot: %s)',
    async (ordinaryBot) => {
      const authority: CliAuthority = {
        kind: 'agent',
        familyId: 'family-1',
        workspaceId: 'ws1',
        projectId: 'project-1',
        projectNameSnapshot: 'Approved project',
        agentProfileId: 'agent-1',
        ordinaryBot,
      }
      getCliAuthorityMock.mockReturnValue(authority)
      const user = {
        id: ordinaryBot ? 'bot-1' : 'u1',
        email: ordinaryBot ? 'bot@example.com' : 'owner@example.com',
        workspaceId: 'ws1',
      }
      requireUserMock.mockReturnValue(user)
      searchCliArtifactsMock.mockResolvedValue({
        kind: 'ok',
        data: {
          artifacts: [],
          limit: 50,
          has_more: false,
          next_cursor: null,
          total: { value: 0, relation: 'eq' },
        },
      })
      const response = await loader({
        context: new RouterContextProvider(),
        url: new URL('https://example.test/api/cli/artifacts?q=body'),
        pattern: '/api/cli/artifacts',
        params: {},
        request: new Request('https://example.test/api/cli/artifacts?q=body'),
      })
      expect(response.status).toBe(200)
      expect(searchCliArtifactsMock).toHaveBeenCalledWith(
        expect.anything(),
        expect.any(Function),
        user,
        expect.objectContaining({ q: 'body', source: 'cli', authority }),
      )
      expect(listCliArtifactsMock).not.toHaveBeenCalled()
      expect(listAgentReadableArtifactsMock).not.toHaveBeenCalled()
    },
  )

  test('returns artifacts for the authenticated user', async () => {
    listCliArtifactsMock.mockResolvedValue({
      kind: 'ok',
      data: {
        artifacts: [
          {
            id: 'abc123def4',
            title: 'Weekly report',
            share_url: 'https://example.test/a/abc123def4',
            visibility: 'private',
            updated_at: '2026-06-18T00:00:00.000Z',
            project_id: null,
          },
        ],
        limit: 50,
        has_more: false,
        next_cursor: null,
      },
    })

    const response = await loader({
      context: new Map(),
      request: new Request(
        'https://example.test/api/cli/artifacts?project_id=&query=report',
      ),
    } as never)
    const body = (await response.json()) as {
      artifacts: Array<{ id: string }>
      has_more: boolean
    }

    expect(response.status).toBe(200)
    expect(body.artifacts[0]?.id).toBe('abc123def4')
    expect(body.has_more).toBe(false)
    expect(listCliArtifactsMock).toHaveBeenCalledWith(
      expect.anything(),
      {
        id: 'u1',
        email: 'owner@example.com',
        workspaceId: 'ws1',
        hd: 'example.com',
      },
      {
        baseUrl: 'https://example.test',
        includeVersionSummaries: true,
        projectId: '',
        query: 'report',
      },
    )
  })

  test('maps invalid cursors to validation_failed', async () => {
    listCliArtifactsMock.mockResolvedValue({ kind: 'invalid-cursor' })

    const response = await loader({
      context: new Map(),
      request: new Request(
        'https://example.test/api/cli/artifacts?cursor=broken',
      ),
    } as never)
    const body = (await response.json()) as { error: { code: string } }

    expect(response.status).toBe(400)
    expect(body.error.code).toBe('validation_failed')
    expect(listCliArtifactsMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ cursor: 'broken' }),
    )
  })

  test('routes agent listings through the widened read scope, including other projects', async () => {
    getCliAuthorityMock.mockReturnValue({
      kind: 'agent',
      familyId: 'family-1',
      workspaceId: 'ws1',
      projectId: 'project-1',
      projectNameSnapshot: 'Approved project',
      agentProfileId: 'agent-1',
    })
    listAgentReadableArtifactsMock.mockResolvedValue({
      kind: 'ok',
      data: { artifacts: [], limit: 50, has_more: false, next_cursor: null },
    })

    const response = await loader({
      context: new Map(),
      request: new Request(
        'https://example.test/api/cli/artifacts?project_id=project-2',
      ),
    } as never)

    expect(response.status).toBe(200)
    expect(listAgentReadableArtifactsMock).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ projectId: 'project-1' }),
      expect.objectContaining({ projectId: 'project-2' }),
    )
    expect(listCliArtifactsMock).not.toHaveBeenCalled()
  })

  test.each([
    ['missing-viewer', 401, null],
    ['invalid-project', 400, 'invalid-destination'],
    ['invalid-cursor', 400, 'validation_failed'],
  ] as const)('maps Agent %s to HTTP %i', async (kind, status, code) => {
    getCliAuthorityMock.mockReturnValue({
      kind: 'agent',
      familyId: 'family-1',
      workspaceId: 'ws1',
      projectId: 'project-1',
      projectNameSnapshot: 'Approved project',
      agentProfileId: 'agent-1',
    })
    listAgentReadableArtifactsMock.mockResolvedValue({ kind })

    const response = await loader({
      context: new Map(),
      request: new Request('https://example.test/api/cli/artifacts'),
    } as never)

    expect(response.status).toBe(status)
    if (code) {
      expect(await response.json()).toMatchObject({ error: { code } })
    } else {
      expect(await response.text()).toBe('Unauthorized')
    }
  })

  test('maps invalid project filters to invalid-destination', async () => {
    listCliArtifactsMock.mockResolvedValue({ kind: 'invalid-project' })

    const response = await loader({
      context: new Map(),
      request: new Request(
        'https://example.test/api/cli/artifacts?project_id=missing',
      ),
    } as never)
    const body = (await response.json()) as {
      error: { code: string; message: string }
    }

    expect(response.status).toBe(400)
    expect(body.error.code).toBe('invalid-destination')
  })
})
