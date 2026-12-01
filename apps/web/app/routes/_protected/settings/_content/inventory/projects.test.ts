import { describe, expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { loaderArgs, routeContext } from '~/test/route-args'
import { serviceCallValues } from '~/test/service-call'
import { settingsAdminGate } from '../../+lib/settings-admin.server'
const mocks = vi.hoisted(() => ({
  projects: vi.fn(),
  artifacts: vi.fn(),
}))
vi.mock('~/services/db.server', () => ({ createDb: () => ({}) }))
vi.mock('~/services/workspace/workspace-inventory.server', () => ({
  loadWorkspaceInventoryProjectsPage: mocks.projects,
  loadWorkspaceInventoryArtifactsPage: mocks.artifacts,
}))
import { loader } from './projects'
describe('inventory projects loader', () => {
  test('loads projects only', async () => {
    mocks.projects.mockResolvedValue({ projects: [], total: 0, page: 1 })
    const context = routeContext({ user: sessionUser({ workspaceId: 'ws1' }) })
    context.set(settingsAdminGate, 'allowed')
    await loader(
      loaderArgs({
        context,
        url: 'https://x/settings/inventory/projects?page=2',
      }),
    )
    expect(serviceCallValues(mocks.projects.mock.calls[0]!)).toEqual(
      expect.arrayContaining(['ws1', 2]),
    )
    expect(mocks.artifacts).not.toHaveBeenCalled()
  })
})
