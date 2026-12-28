import { beforeEach, expect, test, vi } from 'vitest'
import { renderLocaleMarkup } from '~/test/locale-render'
import { routeContext } from '~/test/route-args'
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

import SkillsStartRoute, { loader } from './index'

beforeEach(() => {
  state.devFlags = 'skills'
})

async function open(
  locale: 'ja' | undefined,
  user: ReturnType<typeof sessionUser> | null,
) {
  try {
    return await loader({
      params: { locale },
      context: routeContext({ user }),
    } as never)
  } catch (thrown) {
    return (thrown as Response).headers.get('location')
  }
}

test('a signed-out visitor reads about skills and their samples before signing in', async () => {
  expect(await open('ja', null)).toEqual({ locale: 'ja' })
  const html = renderLocaleMarkup(<SkillsStartRoute />, { locale: 'ja' })
  expect(html).toContain('href="/sign-in?next=%2Fskills"')
  expect(html.match(/artifactshare\.link/g)).toHaveLength(3)
  expect(html.indexOf('/dads.webp')).toBeLessThan(html.indexOf('/fluent.webp'))
  expect(html).toContain('承認したものではありません')
})

test('a signed-in visitor goes straight to the skills page', async () => {
  expect(await open('ja', sessionUser())).toBe('/skills')
})

test('before skills are on for everyone, visitors go to the early access page', async () => {
  state.devFlags = ''
  expect(await open('ja', null)).toBe('/ja/skills/early-access')
  expect(await open(undefined, null)).toBe('/skills/early-access')
})
