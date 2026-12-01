import { sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { beforeEach, describe, expect, test, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  workspace: vi.fn(),
  canEdit: vi.fn(),
  lookup: vi.fn(),
  save: vi.fn(),
}))

vi.mock('cloudflare:workers', () => ({ env: {} }))
vi.mock('~/middleware/auth', () => ({ requireUserApiMiddleware: vi.fn() }))
vi.mock('~/services/db.server', () => ({ createDb: () => ({}) }))
vi.mock('~/services/project/project-external-posting.server', () => ({
  isExternalPostingEnabledForWorkspace: async () => true,
}))
vi.mock('~/services/project/projects.server', () => ({
  canEditProjectContainer: mocks.canEdit,
  getProjectContainerWorkspaceId: mocks.workspace,
}))
vi.mock('~/services/project/project-share-defaults.server', () => ({
  lookupProjectShareDefaultUsers: mocks.lookup,
  saveProjectShareDefaults: mocks.save,
}))

import { action } from './api.projects.$id.share-defaults'

function post(body: unknown) {
  return action({
    request: new Request(
      'https://artifactshare.com/api/projects/p1/share-defaults',
      {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: typeof body === 'string' ? body : JSON.stringify(body),
      },
    ),
    params: { id: 'p1' },
    context: routeContext({
      user: sessionUser({ id: 'u1', email: 'owner@example.com' }),
    }),
  } as never)
}

async function errorCode(response: Response) {
  return ((await response.json()) as { error: { code: string } }).error.code
}

describe('project share defaults route', () => {
  beforeEach(() => {
    mocks.workspace.mockReset().mockResolvedValue('w1')
    mocks.canEdit.mockReset().mockResolvedValue(true)
    mocks.lookup.mockReset().mockResolvedValue({ kind: 'ok', entries: [] })
    mocks.save.mockReset().mockResolvedValue('ok')
  })

  test('looks up emails', async () => {
    const response = await post({ action: 'lookup', emails: ['a@b.c'] })
    expect(response.status).toBe(200)
    expect(mocks.lookup.mock.calls[0]?.[4]).toEqual(['a@b.c'])
  })

  test.each([
    { action: 'lookup' },
    { action: 'lookup', emails: [1] },
    { action: 'lookup', emails: Array(101).fill('a@b.c') },
  ])('refuses lookup %j', async (body) => {
    const response = await post(body)
    expect(response.status).toBe(400)
    expect(await errorCode(response)).toBe('invalid-lookup-body')
    expect(mocks.lookup).not.toHaveBeenCalled()
  })

  test('saves changes with missing lists as empty', async () => {
    const response = await post({
      addEntries: [{ email: 'a@b.c', role: 'contributor' }],
    })
    expect(response.status).toBe(200)
    expect(mocks.save.mock.calls[0]?.[4]).toEqual({
      addEmails: [],
      addEntries: [{ email: 'a@b.c', role: 'contributor' }],
      removeEmails: [],
      roleChanges: [],
    })
  })

  test.each([
    ['not json', 'Invalid save body.'],
    [{ addEmails: 'a@b.c' }, 'Invalid save body.'],
    [
      { roleChanges: [{ email: 'a@b.c', role: 'owner' }] },
      'Invalid save body.',
    ],
    [{ removeEmails: Array(101).fill('a@b.c') }, 'Too many emails.'],
    [{}, 'No changes to save.'],
  ])('refuses save %j', async (body, message) => {
    const response = await post(body)
    expect(response.status).toBe(400)
    expect(await response.json()).toMatchObject({
      error: { code: 'invalid-save-body', message },
    })
    expect(mocks.save).not.toHaveBeenCalled()
  })

  test('a project the user cannot reach reads as not found', async () => {
    mocks.workspace.mockResolvedValue(null)
    const missing = await post({ addEmails: ['a@b.c'] })
    expect(missing.status).toBe(404)
    mocks.workspace.mockResolvedValue('w1')
    mocks.lookup.mockResolvedValue({ kind: 'not-found' })
    expect((await post({ action: 'lookup', emails: [] })).status).toBe(404)
    mocks.save.mockResolvedValue('not-found')
    expect((await post({ addEmails: ['a@b.c'] })).status).toBe(404)
    mocks.save.mockResolvedValue('forbidden')
    expect((await post({ addEmails: ['a@b.c'] })).status).toBe(403)
  })
})
