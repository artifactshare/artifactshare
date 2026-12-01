import type { CliAuthority } from '~/lib/cli-authority-policy'
import { beforeEach, describe, expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { loaderArgs } from '~/test/route-args'

const requireUserApiWithBearerMiddlewareMock = vi.hoisted(() => vi.fn())
const createDbMock = vi.hoisted(() => vi.fn())
const resolveCliCandidatesMock = vi.hoisted(() => vi.fn())

vi.mock('~/middleware/auth', () => ({
  requireUserApiWithBearerMiddleware: requireUserApiWithBearerMiddlewareMock,
}))
vi.mock('~/services/db.server', () => ({
  createDb: createDbMock,
  withDb: (fn: (db: unknown) => unknown) => fn(createDbMock()),
}))
vi.mock('~/services/cli/cli-resolve.server', () => ({
  resolveCliCandidates: resolveCliCandidatesMock,
}))

import { loader } from './api.cli.resolve'

const viewer = sessionUser({ email: 'owner@example.com', hd: 'example.com' })

describe('/api/cli/resolve', () => {
  beforeEach(() => {
    requireUserApiWithBearerMiddlewareMock.mockReset()
    createDbMock.mockReset()
    resolveCliCandidatesMock.mockReset()
    createDbMock.mockReturnValue({
      destroy: vi.fn().mockResolvedValue(undefined),
    })
  })

  test('denies an unknown authority for GET before accessing artifact or project data', async () => {
    const response = await loader(
      loaderArgs({
        url: 'https://example.test/api/cli/resolve?q=report',
        user: viewer,
        cliAuthority: { kind: 'unknown' } as unknown as CliAuthority,
      }),
    )
    expect(response.status).toBe(403)
    await expect(response.json()).resolves.toMatchObject({
      error: { code: 'scope-denied' },
    })
    expect(resolveCliCandidatesMock).not.toHaveBeenCalled()
  })

  test('requires a query', async () => {
    const response = await loader(
      loaderArgs({
        url: 'https://example.test/api/cli/resolve?q=',
        user: viewer,
      }),
    )
    const body = (await response.json()) as {
      error: { code: string; message: string }
    }

    expect(response.status).toBe(400)
    expect(body.error.code).toBe('invalid-query')
    expect(createDbMock).not.toHaveBeenCalled()
  })

  test('returns candidates for the authenticated user', async () => {
    resolveCliCandidatesMock.mockResolvedValue({
      query: 'Weekly report',
      candidates: [
        {
          kind: 'artifact',
          id: 'abc123def4',
          title: 'Weekly report',
          artifact_kind: 'markdown_page',
          visibility: 'private',
          project: null,
          owner: { id: 'u1', email: 'owner@example.com' },
          updated_at: '2026-06-18T00:00:00.000Z',
          match: { kind: 'title', confidence: 'exact' },
        },
      ],
      has_more: false,
    })

    const response = await loader(
      loaderArgs({
        url: 'https://example.test/api/cli/resolve?q=Weekly%20report',
        user: viewer,
      }),
    )
    const body = (await response.json()) as {
      query: string
      candidates: Array<{ id: string }>
      has_more: boolean
    }

    expect(response.status).toBe(200)
    expect(body.query).toBe('Weekly report')
    expect(body.candidates[0]?.id).toBe('abc123def4')
    expect(body.has_more).toBe(false)
    expect(resolveCliCandidatesMock).toHaveBeenCalledWith(
      expect.anything(),
      viewer,
      'Weekly report',
    )
  })
})
