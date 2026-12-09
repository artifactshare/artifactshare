import { sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const moveShareableContainer = vi.hoisted(() => vi.fn())

vi.mock('cloudflare:workers', () => ({ env: {} }))
vi.mock('~/middleware/auth', () => ({ requireUserApiMiddleware: vi.fn() }))
vi.mock('~/services/db.server', () => ({ createDb: () => ({}) }))
vi.mock('~/modules/organize', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/modules/organize')>()),
  moveShareableContainer,
}))

import { action } from './api.shareables.$id.move'

const viewer = sessionUser()

function move(body: unknown) {
  return action({
    request: new Request('https://artifactshare.com/api/shareables/s1/move', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    params: { id: 's1' },
    context: routeContext({ user: viewer }),
  } as never)
}

describe('web move route', () => {
  beforeEach(() => {
    moveShareableContainer.mockReset().mockResolvedValue({
      kind: 'ok',
      containerId: 'c1',
      containerName: 'Plans',
      audience: { kind: 'adopted-project', from: 'private' },
    })
  })

  test.each([
    ['home', { type: 'inbox' }],
    [{ project_id: 'p1' }, { type: 'project', projectId: 'p1' }],
  ])('reads destination %j', async (destination, expected) => {
    const response = await move({ destination })
    expect(response.status).toBe(200)
    expect(moveShareableContainer).toHaveBeenCalledWith(
      {},
      viewer,
      's1',
      expected,
      null,
      { keepVisibility: false },
    )
  })

  test('passes keep_visibility and returns the audience outcome', async () => {
    const response = await move({
      destination: { project_id: 'p1' },
      keep_visibility: true,
    })
    expect(moveShareableContainer).toHaveBeenCalledWith(
      {},
      viewer,
      's1',
      { type: 'project', projectId: 'p1' },
      null,
      { keepVisibility: true },
    )
    expect(await response.json()).toEqual({
      kind: 'ok',
      containerId: 'c1',
      containerName: 'Plans',
      audience: { kind: 'adopted-project', from: 'private' },
    })
  })

  test.each([
    {},
    { destination: '' },
    { destination: 'inbox' },
    { destination: 'p1' },
    { destination: { project_id: '' } },
    'x',
  ])('refuses %j before moving', async (body) => {
    const response = await move(body)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      error: { code: 'invalid-destination' },
    })
    expect(moveShareableContainer).not.toHaveBeenCalled()
  })
})
