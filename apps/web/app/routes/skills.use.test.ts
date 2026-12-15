import { RouterContextProvider } from 'react-router'
import { beforeEach, expect, test, vi } from 'vitest'
import { userContext } from '~/middleware/context'
import { sessionUser } from '~/test/auth-fixtures'

const state = vi.hoisted(() => ({ devFlags: 'skills' }))
vi.mock('cloudflare:workers', () => ({
  env: {
    APP_ENV: 'development',
    get DEV_FLAGS() {
      return state.devFlags
    },
  },
}))

import { loader } from './skills.use'

let context: RouterContextProvider

beforeEach(() => {
  context = new RouterContextProvider()
  state.devFlags = 'skills'
})

async function destination() {
  const response = (await loader({
    context,
    request: new Request('https://artifactshare.com/skills/use'),
    params: {},
  } as never)) as Response
  return response.headers.get('Location')
}

test('a signed-out visitor is sent to the early access page', async () => {
  expect(await destination()).toBe('/skills/early-access')
})

test('a member whose workspace has skills is sent to the skill settings', async () => {
  context.set(userContext, sessionUser())
  expect(await destination()).toBe('/settings/skills')
})

test('a member whose workspace has no skills yet is sent to the early access page', async () => {
  state.devFlags = ''
  context.set(userContext, sessionUser())
  expect(await destination()).toBe('/skills/early-access')
})
