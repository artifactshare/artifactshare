import { RouterContextProvider } from 'react-router'
import type { ShouldRevalidateFunctionArgs } from 'react-router'
import { expect, test, vi } from 'vitest'
import { userContext } from '~/middleware/context'
import { appShellShouldRevalidate } from './+lib/app-shell-revalidation'
import { loaderArgs } from '~/test/route-args'
import { loader as navMenuLoader } from '~/routes/api.nav-menu'
import { loadAppShell } from './+lib/app-shell.server'

const joined = vi.hoisted(() => vi.fn())
const flags = vi.hoisted(() => ({ dev: '' }))
vi.mock('cloudflare:workers', () => ({
  env: {
    BETTER_AUTH_URL: 'https://example.com',
    APP_ENV: 'development',
    get DEV_FLAGS() {
      return flags.dev
    },
  },
}))
vi.mock('~/modules/organize', () => ({
  listJoinedProjectsForDropdown: joined,
}))
vi.mock('~/services/db.server', () => ({ createDb: () => ({}) }))
vi.mock('./settings/+lib/settings-request.server', () => ({
  settingsWorkspace: async () => ({ name: 'Example workspace' }),
}))

function signedIn() {
  const context = new RouterContextProvider()
  context.set(userContext, {
    id: 'viewer',
    email: 'viewer@example.test',
    emailVerified: true,
    workspaceId: 'ws1',
    kind: 'human',
    name: 'Viewer',
    image: null,
    locale: null,
    hd: null,
    msTenantId: null,
  })
  return context
}

test('the header lists the joined projects it read', async () => {
  joined.mockResolvedValueOnce([
    {
      id: 'p1',
      name: 'Launch',
      workspaceId: 'ws1',
      workspaceName: undefined,
      updatedAt: '2026-11-01T00:00:00.000Z',
      fileCount: 4,
      newCount: 2,
    },
  ])
  const shell = await loadAppShell(signedIn())
  expect(shell).toMatchObject({
    workspaceName: 'Example workspace',
    user: { id: 'viewer' },
    joinedProjects: [
      { id: 'p1', name: 'Launch', newCount: 2, workspaceName: undefined },
    ],
  })
})

test('the header lists the skills page only where skills are on', async () => {
  joined.mockResolvedValue([])
  flags.dev = ''
  expect((await loadAppShell(signedIn())).skills).toBe(false)
  flags.dev = 'skills'
  expect((await loadAppShell(signedIn())).skills).toBe(true)
  flags.dev = ''
})

test('the menu lists the meetings page only where meetings are on', async () => {
  joined.mockResolvedValue([])
  expect((await loadAppShell(signedIn())).meetings).toBe(false)
  flags.dev = 'meetings'
  expect((await loadAppShell(signedIn())).meetings).toBe(true)
  flags.dev = ''
})

test('the left menu, with room for more projects, shows only where its flag is on', async () => {
  joined.mockImplementation(async (_db, _user, limit: number) =>
    Array.from({ length: limit }, (_, index) => ({
      id: `p${index}`,
      name: `Project ${index}`,
      newCount: 0,
    })),
  )
  const off = await loadAppShell(signedIn())
  expect(off.leftNav).toBe(false)
  expect(off.joinedProjects).toHaveLength(5)
  flags.dev = 'left-nav'
  const on = await loadAppShell(signedIn())
  expect(on.leftNav).toBe(true)
  expect(on.joinedProjects.length).toBeGreaterThan(8)
  flags.dev = ''
})

test('a failed joined-projects read leaves the header with an empty list', async () => {
  joined.mockRejectedValueOnce(new TypeError('query failed'))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const shell = await loadAppShell(signedIn())
  expect(shell.joinedProjects).toEqual([])
  expect(log.mock.calls).toEqual([
    [
      {
        operation: 'app-shell.joined-projects',
        cause: 'TypeError',
        frames: expect.any(Array),
      },
    ],
  ])
  log.mockRestore()
})

function navigation(
  current: string,
  next: string,
  defaultShouldRevalidate: boolean,
): ShouldRevalidateFunctionArgs {
  return {
    currentUrl: new URL(current, 'https://example.test'),
    currentParams: {},
    nextUrl: new URL(next, 'https://example.test'),
    nextParams: {},
    defaultShouldRevalidate,
  }
}

function submission(
  formAction: string,
  intent: string,
): ShouldRevalidateFunctionArgs {
  const formData = new FormData()
  formData.set('intent', intent)
  const here = new URL(formAction, 'https://example.test')
  return {
    currentUrl: here,
    currentParams: {},
    nextUrl: here,
    nextParams: {},
    formMethod: 'POST',
    formAction,
    formEncType: 'application/x-www-form-urlencoded',
    formData,
    actionResult: { ok: true },
    actionStatus: 200,
    defaultShouldRevalidate: true,
  }
}

test.each([
  ['another tab of the same page', '/projects?tab=a', '/projects?tab=b'],
  ['other search conditions', '/search?q=alpha', '/search?q=beta&owner=me'],
])('%s keeps the header', (_, current, next) => {
  expect(appShellShouldRevalidate(navigation(current, next, true))).toBe(false)
})

test.each([
  ['another page of the same list', '/files', '/files?page=2'],
  ['a search outside its conditions', '/search?q=a', '/search?q=a&x=1'],
  ['the same URL again', '/files', '/files'],
])('%s follows the router and rereads the header', (_, current, next) => {
  expect(appShellShouldRevalidate(navigation(current, next, true))).toBe(true)
})

test('moving to another page under the shell keeps what the router keeps', () => {
  expect(
    appShellShouldRevalidate(navigation('/settings', '/projects/p1', false)),
  ).toBe(false)
})

test.each([
  ['/settings/tokens', 'create', false],
  ['/set-theme', '', false],
  ['/settings/general', 'update-workspace-name', true],
  ['/settings?index', 'remove-member', true],
  ['/projects/p1', 'seen', true],
  ['/projects/p1', 'leave-project', true],
])(
  'a %s %s submission rereads the header: %s',
  (formAction, intent, rereads) => {
    expect(appShellShouldRevalidate(submission(formAction, intent))).toBe(
      rereads,
    )
  },
)

test('the menu on a file page gets its projects and optional pages, and nothing else', async () => {
  joined.mockResolvedValue([{ id: 'p1', name: 'Launch', newCount: 2 }])
  flags.dev = 'left-nav,skills'
  expect(
    await (await navMenuLoader(loaderArgs({ context: signedIn() }))).json(),
  ).toEqual({
    joinedProjects: [{ id: 'p1', name: 'Launch', newCount: 2 }],
    skills: true,
    meetings: false,
  })
  flags.dev = ''
})
