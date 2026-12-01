import { describe, expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { loaderArgs, routeContext } from '~/test/route-args'
import { serviceCallValues } from '~/test/service-call'
import { settingsAdminGate } from '../../+lib/settings-admin.server'
const mocks = vi.hoisted(() => ({
  artifacts: vi.fn(),
  projects: vi.fn(),
}))
vi.mock('~/services/db.server', () => ({ createDb: () => ({}) }))
vi.mock('~/services/workspace/workspace-inventory.server', () => ({
  loadWorkspaceInventoryArtifactsPage: mocks.artifacts,
  loadWorkspaceInventoryProjectsPage: mocks.projects,
  parseInventoryArtifactsFilters: (p: URLSearchParams) => ({
    visibility: p.get('visibility') === 'link' ? 'link' : 'all',
    sort: p.get('sort') === 'size' ? 'size' : 'updated',
    page: 1,
  }),
}))
import { loader } from './artifacts'
describe('inventory artifacts loader', () => {
  test('loads artifacts only', async () => {
    mocks.artifacts.mockResolvedValue({ artifacts: [], total: 0, page: 1 })
    const context = routeContext({ user: sessionUser({ workspaceId: 'ws1' }) })
    context.set(settingsAdminGate, 'allowed')
    await loader(
      loaderArgs({
        context,
        url: 'https://x/settings/inventory/artifacts?visibility=link&sort=size',
      }),
    )
    expect(serviceCallValues(mocks.artifacts.mock.calls[0]!)).toEqual(
      expect.arrayContaining(['ws1', 'link', 'size', 1]),
    )
    expect(mocks.projects).not.toHaveBeenCalled()
  })
})
