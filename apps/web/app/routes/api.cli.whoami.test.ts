import { describe, expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { loaderArgs } from '~/test/route-args'

vi.mock('~/middleware/auth', () => ({
  requireUserApiWithBearerMiddleware: vi.fn(),
}))

import { loader } from './api.cli.whoami'

describe('/api/cli/whoami', () => {
  test.each([
    ['personal', null, null, false],
    ['hosted domain', 'example.com', null, true],
    ['claimed domain', 'example.com', null, true],
    ['tenant only', null, 'ws1', true],
  ])(
    'reports workspace capability for %s',
    async (_name, hd, msTenantId, available) => {
      const response = await loader(
        loaderArgs({
          user: sessionUser({ email: 'user@example.com', hd, msTenantId }),
        }),
      )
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

  test('returns the authenticated user and workspace', async () => {
    const response = await loader(
      loaderArgs({
        user: sessionUser({ email: 'owner@example.com', hd: 'example.com' }),
      }),
    )
    const body = (await response.json()) as {
      user: { id: string; email: string }
      workspace: { id: string; hosted_domain: string | null }
      auth: { kind: string }
    }

    expect(response.status).toBe(200)
    expect(body.user).toEqual({ id: 'u1', email: 'owner@example.com' })
    expect(body.workspace).toEqual({
      id: 'ws1',
      hosted_domain: 'example.com',
      visibility_available: true,
    })
    expect(body.auth.kind).toBe('bearer_or_session')
  })
})
