import { expect, test } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { loaderArgs } from '~/test/route-args'
import { loader } from './usage'

test('redirects authenticated usage visits to billing', () => {
  const response = loader(
    loaderArgs({
      user: sessionUser(),
      url: 'https://example.test/settings/usage',
    }),
  )
  expect(response.status).toBe(302)
  expect(response.headers.get('Location')).toBe('/settings/billing')
})

test('refuses a usage visit that reached the route without the auth middleware', () => {
  expect(() =>
    loader(loaderArgs({ url: 'https://example.test/settings/usage' })),
  ).toThrow('requireUser called from a route without requireUserMiddleware')
})
