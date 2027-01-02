import { describe, expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { loaderArgs, routeContext } from '~/test/route-args'
import { serviceCallValues } from '~/test/service-call'
import { settingsAdminGate } from '../+lib/settings-admin.server'

const mocks = vi.hoisted(() => ({
  loadAuditEventsPage: vi.fn(),
}))

vi.mock('cloudflare:workers', () => ({
  env: { APP_ENV: 'development' },
  waitUntil: () => {},
}))
vi.mock('~/services/db.server', () => ({ createDb: () => ({}) }))
vi.mock('~/modules/membership', () => ({
  loadAuditEventsPage: mocks.loadAuditEventsPage,
}))

import { loader } from './activity'

// Refusals are the admin gate's, covered with the real route topology in
// settings-admin-gate.test.ts.
describe('/settings/activity loader', () => {
  test('loads the requested page of activity for an admitted admin', async () => {
    const data = { events: [], total: 0, page: 1 }
    mocks.loadAuditEventsPage.mockResolvedValueOnce(data)
    const context = routeContext({ user: sessionUser({ workspaceId: 'ws1' }) })
    context.set(settingsAdminGate, 'allowed')

    await expect(
      loader(
        loaderArgs({
          context,
          url: 'https://example.test/settings/activity?page=2',
        }),
      ),
    ).resolves.toEqual(data)
    expect(serviceCallValues(mocks.loadAuditEventsPage.mock.calls[0]!)).toEqual(
      expect.arrayContaining(['ws1', 2]),
    )
  })
})
