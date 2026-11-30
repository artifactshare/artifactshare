import { beforeEach, describe, expect, test, vi } from 'vitest'

const moveShareableContainer = vi.hoisted(() => vi.fn())

vi.mock('cloudflare:workers', () => ({ env: {} }))
vi.mock('~/middleware/auth', () => ({ requireUserApiMiddleware: vi.fn() }))
vi.mock('~/middleware/context', () => ({ requireUser: () => ({ id: 'u1' }) }))
vi.mock('~/services/db.server', () => ({ createDb: () => ({}) }))
vi.mock('~/services/shareable-move.server', async (importOriginal) => ({
  ...(await importOriginal<
    typeof import('~/services/shareable-move.server')
  >()),
  moveShareableContainer,
}))

import { action } from './api.shareables.$id.move'

function move(body: unknown) {
  return action({
    request: new Request('https://artifactshare.com/api/shareables/s1/move', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: typeof body === 'string' ? body : JSON.stringify(body),
    }),
    params: { id: 's1' },
    context: {},
  } as never)
}

describe('web move route', () => {
  beforeEach(() => {
    moveShareableContainer.mockReset().mockResolvedValue({
      kind: 'ok',
      containerId: 'c1',
      containerName: 'Plans',
    })
  })

  test.each([
    ['home', { type: 'inbox' }],
    [{ project_id: 'p1' }, { type: 'project', projectId: 'p1' }],
    // The form the web client sent before it used the CLI form.
    ['inbox', { type: 'inbox' }],
    ['p1', { type: 'project', projectId: 'p1' }],
  ])('reads destination %j', async (destination, expected) => {
    const response = await move({ destination })
    expect(response.status).toBe(200)
    expect(moveShareableContainer).toHaveBeenCalledWith(
      {},
      { id: 'u1' },
      's1',
      expected,
    )
  })

  test.each([
    {},
    { destination: '' },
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
