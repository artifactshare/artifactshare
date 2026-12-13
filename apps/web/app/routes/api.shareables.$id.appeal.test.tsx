import type { SessionUser } from '~/lib/user'
import { sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const appealLinkSuspension = vi.hoisted(() => vi.fn())

vi.mock('~/middleware/auth', () => ({ requireUserApiMiddleware: vi.fn() }))
vi.mock('~/services/db.server', () => ({ createDb: () => ({}) }))
vi.mock('~/modules/sharing', () => ({ appealLinkSuspension }))

import { LINK_APPEAL_MESSAGE_MAX } from '~/lib/link-appeal'
import { action, loader } from './api.shareables.$id.appeal'

function post(body: unknown) {
  return new Request(
    'https://artifactshare.com/api/shareables/abc123def4/appeal',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    },
  )
}
const params = { id: 'abc123def4' }

let viewer: SessionUser = sessionUser()

describe('link appeal route', () => {
  beforeEach(() => {
    viewer = sessionUser({ id: 'owner-1' })
    appealLinkSuspension.mockReset().mockResolvedValue({ kind: 'appealed' })
  })

  test('rejects GET and empty or oversized messages before touching the service', async () => {
    expect(loader().status).toBe(405)
    for (const body of [
      {},
      { message: '   ' },
      { message: 'x'.repeat(LINK_APPEAL_MESSAGE_MAX + 1) },
      { message: '📄'.repeat(LINK_APPEAL_MESSAGE_MAX + 1) },
      'not json',
    ]) {
      const response = await action({
        request: post(body),
        params,
        context: routeContext({ user: viewer }),
      } as never)
      expect(response.status).toBe(400)
    }
    expect(appealLinkSuspension).not.toHaveBeenCalled()
  })

  test('counts the trimmed message in characters', async () => {
    const message = '📄'.repeat(LINK_APPEAL_MESSAGE_MAX)
    const response = await action({
      request: post({ message: `  ${message}  ` }),
      params,
      context: routeContext({ user: viewer }),
    } as never)
    expect(response.status).toBe(200)
    expect(appealLinkSuspension).toHaveBeenCalledWith(
      expect.anything(),
      viewer,
      { shareableId: 'abc123def4', message },
    )
  })

  test('records the owner appeal and maps the service outcomes', async () => {
    const ok = await action({
      request: post({ message: ' Our report. ' }),
      params,
      context: routeContext({ user: viewer }),
    } as never)
    expect(ok.status).toBe(200)
    expect(appealLinkSuspension).toHaveBeenCalledWith(
      expect.anything(),
      viewer,
      { shareableId: 'abc123def4', message: 'Our report.' },
    )
    for (const [kind, status] of [
      ['forbidden', 403],
      ['not-found', 404],
      ['not-suspended', 409],
      ['cooldown', 429],
    ] as const) {
      appealLinkSuspension.mockResolvedValueOnce({
        kind,
        againAt: '2026-09-07T03:00:00.000Z',
      })
      const response = await action({
        request: post({ message: 'again' }),
        params,
        context: routeContext({ user: viewer }),
      } as never)
      expect(response.status).toBe(status)
    }
  })

  test('a request inside the hour says when the owner can ask again', async () => {
    const againAt = new Date(Date.now() + 40 * 60 * 1000).toISOString()
    appealLinkSuspension.mockResolvedValueOnce({ kind: 'cooldown', againAt })
    const response = await action({
      request: post({ message: 'again' }),
      params,
      context: routeContext({ user: viewer }),
    } as never)
    expect(response.status).toBe(429)
    expect(Number(response.headers.get('Retry-After'))).toBeGreaterThan(2390)
    expect(await response.json()).toMatchObject({
      error: { code: 'appeal-cooldown', details: { againAt } },
    })
  })
})
