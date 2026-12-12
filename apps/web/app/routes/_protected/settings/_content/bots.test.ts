import { test, expect, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { actionArgs, routeContext } from '~/test/route-args'
import { settingsAdminGate } from '../+lib/settings-admin.server'

vi.mock('cloudflare:workers', () => ({ env: {} }))

const services = vi.hoisted(() => ({
  isFlagOn: vi.fn(),
  removeBotProjectRole: vi.fn(),
}))

const db = vi.hoisted(() => ({}))

vi.mock('~/services/db.server', () => ({ createDb: () => db }))
vi.mock('~/lib/feature-flags.server', () => ({
  isFlagOn: services.isFlagOn,
}))
vi.mock('~/modules/membership', async (importOriginal) => ({
  ...(await importOriginal<typeof import('~/modules/membership')>()),
  listWorkspaceBots: vi.fn(),
  cancelWorkspaceBot: vi.fn(),
  createWorkspaceBot: vi.fn(),
  reissueWorkspaceBotCredential: vi.fn(),
  stopWorkspaceBot: vi.fn(),
  removeBotProjectRole: services.removeBotProjectRole,
}))

import { action } from './bots'

// Who may reach the bots page is the admin gate's decision, covered with the
// real route topology in settings-admin-gate.test.ts; these requests passed it.
const viewer = sessionUser({ id: 'user-1', workspaceId: 'workspace-1' })

function admittedContext() {
  const context = routeContext({ user: viewer })
  context.set(settingsAdminGate, 'allowed')
  return context
}

test.each(['ok', 'forbidden', 'not-found'] as const)(
  'removing a project role is available with creation off and preserves %s result',
  async (kind) => {
    services.isFlagOn.mockResolvedValue(false)
    services.removeBotProjectRole.mockResolvedValue({ kind })
    const response = await action(
      actionArgs({
        request: new Request('https://example.com/settings/bots', {
          method: 'POST',
          body: JSON.stringify({
            intent: 'remove-project',
            botUserId: 'bot',
            projectId: 'b',
          }),
        }),
        context: admittedContext(),
      }),
    )
    expect(response.data).toEqual({
      ok: kind === 'ok',
      code: kind,
      intent: 'remove-project',
    })
    expect(response.init?.status).toBe(
      kind === 'ok' ? 200 : kind === 'forbidden' ? 403 : 404,
    )
    expect(services.removeBotProjectRole).toHaveBeenLastCalledWith(
      db,
      { id: viewer.id, workspaceId: viewer.workspaceId },
      { botUserId: 'bot', projectId: 'b' },
    )
  },
)

test.each([
  { intent: 'remove-project', botUserId: 'bot' },
  { intent: 'remove-project', botUserId: 'bot', projectId: '' },
  { intent: 'stop', botUserId: '' },
  { intent: 'rename', botUserId: 'bot' },
  { intent: 'create', name: 'Reports', projectId: 'b' },
  'not an object',
])('rejects a malformed bot request as invalid-body: %j', async (input) => {
  services.removeBotProjectRole.mockClear()
  const response = await action(
    actionArgs({
      request: new Request('https://example.com/settings/bots', {
        method: 'POST',
        body: JSON.stringify(input),
      }),
      context: admittedContext(),
    }),
  )
  expect(response.data).toMatchObject({ ok: false, code: 'invalid-body' })
  expect(response.init?.status).toBe(400)
  expect(services.removeBotProjectRole).not.toHaveBeenCalled()
})
