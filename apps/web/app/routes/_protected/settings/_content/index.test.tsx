import { sessionUser } from '~/test/auth-fixtures'
import { actionArgs, routeContext } from '~/test/route-args'
import {
  RouterProvider,
  createMemoryRouter,
  Outlet,
  useFetcher,
} from 'react-router'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { describe, expect, test, vi } from 'vitest'
import { LocaleProvider } from '~/hooks/use-t'

vi.mock('cloudflare:workers', () => ({ env: {} }))

const services = vi.hoisted(() => ({
  grantWorkspaceAdmin: vi.fn(),
  revokeWorkspaceAdmin: vi.fn(),
  revokeWorkspaceMemberCliSessions: vi.fn(),
  transferWorkspaceOwner: vi.fn(),
  removeWorkspaceMember: vi.fn(),
  restoreWorkspaceMember: vi.fn(),
  transferRemovedMemberAssets: vi.fn(),
  updateWorkspaceName: vi.fn(),
}))

vi.mock('~/services/db.server', () => ({ createDb: () => ({}) }))
vi.mock('~/modules/membership', () => services)

const pageState = vi.hoisted(() => ({ context: null as unknown }))

vi.mock('@artifactshare/ui/dropdown-menu', () => ({
  DropdownMenu: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuTrigger: ({ children }: { children: ReactNode }) => (
    <>{children}</>
  ),
  DropdownMenuContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  DropdownMenuItem: ({ children }: { children: ReactNode }) => (
    <button type="button">{children}</button>
  ),
  DropdownMenuSeparator: () => <hr />,
}))

vi.mock('@artifactshare/ui/alert-dialog', () => ({
  AlertDialog: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  AlertDialogContent: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  AlertDialogHeader: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  AlertDialogFooter: ({ children }: { children: ReactNode }) => (
    <div>{children}</div>
  ),
  AlertDialogTitle: ({ children }: { children: ReactNode }) => (
    <h2>{children}</h2>
  ),
  AlertDialogDescription: ({ children }: { children: ReactNode }) => (
    <p>{children}</p>
  ),
  AlertDialogAction: ({ children, ...props }: { children: ReactNode }) => (
    <button {...props}>{children}</button>
  ),
  AlertDialogCancel: ({ children, ...props }: { children: ReactNode }) => (
    <button {...props}>{children}</button>
  ),
}))

vi.mock('~/components/form/settings-page', () => ({
  SettingsPage: ({ children }: { children: ReactNode }) => (
    <main>{children}</main>
  ),
}))
vi.mock('~/components/form/settings-section', () => ({
  SettingsSection: ({
    title,
    description,
    actions,
    children,
  }: {
    title: string
    description: string
    actions?: ReactNode
    children: ReactNode
  }) => (
    <section>
      <h2>{title}</h2>
      <p>{description}</p>
      {actions}
      {children}
    </section>
  ),
}))
vi.mock('../+components/team-user', () => ({
  TeamUser: ({ name, email }: { name: string; email: string }) => (
    <span>
      {name} {email}
    </span>
  ),
}))

vi.mock('../+components/upgrade-notice', () => ({ UpgradeNotice: () => null }))

import { action } from './index'
import TeamMembersPage from './index'
import BotsPage from './bots'
import { MemberConfirmation } from '../+components/member-confirmation'
import { NO_ASSET_TRANSFER } from '../+components/recipient-picker'
import type { TeamContributor } from '~/lib/team-management'
import type { WorkspaceBotRow } from '~/modules/membership'

const viewer = sessionUser({ id: 'owner', workspaceId: 'workspace' })

function postForm(fields: Record<string, string> | [string, string][]) {
  const form = new URLSearchParams(fields)
  return new Request('https://artifactshare.com/settings', {
    method: 'POST',
    body: form,
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
  })
}

function member(
  id: string,
  role: 'owner' | 'admin' | 'member',
): TeamContributor {
  return {
    id,
    role,
    email: `${id}@example.com`,
    name: id,
    image: null,
    firstContributedAt: null,
    lastContributedAt: null,
    pendingUploads: 0,
    isAdmin: role === 'owner' || role === 'admin',
  }
}

function renderPage({
  currentUserRole,
  members,
  locale = 'en',
}: {
  currentUserRole: 'owner' | 'admin' | 'member'
  members: TeamContributor[]
  locale?: 'en' | 'ja'
}) {
  pageState.context = {
    kind: 'team',
    workspace: { id: 'workspace', name: 'Example', plan: 'team' },
    user: {
      id: currentUserRole === 'owner' ? 'owner' : currentUserRole,
      email: `${currentUserRole}@example.com`,
      name: currentUserRole,
      image: null,
    },
    currentUserIsAdmin: currentUserRole !== 'member',
    currentUserRole,
  }
  const loaderData = {
    membersPage: { members, total: members.length, page: 1 },
    hasMeetings: false,
    removedMembers: [],
    filters: { query: '', role: 'all', activity: 'all', page: 1 },
  } satisfies Parameters<typeof TeamMembersPage>[0]['loaderData']
  return renderToStaticMarkup(
    <LocaleProvider locale={locale}>
      <RouterProvider
        router={createMemoryRouter([
          {
            element: <Outlet context={pageState.context} />,
            children: [
              {
                path: '/',
                element: <TeamMembersPage loaderData={loaderData} />,
              },
            ],
          },
        ])}
      />
    </LocaleProvider>,
  )
}

describe('/settings role actions', () => {
  test.each([
    ['ok', 'removed'],
    ['invalid', 'removed-transfer-failed'],
  ])(
    'reports the committed removal after a transfer returning %s',
    async (kind, status) => {
      services.removeWorkspaceMember.mockResolvedValueOnce({ kind: 'ok' })
      services.transferRemovedMemberAssets.mockResolvedValueOnce({ kind })
      const request = postForm({
        intent: 'remove-member',
        userId: 'target',
        recipientUserId: 'owner',
      })
      const response = await action({
        request,
        context: routeContext({ user: viewer }),
        params: {},
        url: new URL(request.url),
        pattern: '/settings',
      })
      expect(response.data).toEqual({
        code: status,
        ok: kind === 'ok',
        intent: 'remove-member',
        ...(kind !== 'ok' && { removalCommitted: true }),
      })
      expect(response.init?.status).toBe(kind === 'ok' ? 200 : 409)
    },
  )
  test('transfers the removed member assets after a successful removal', async () => {
    services.removeWorkspaceMember.mockResolvedValueOnce({ kind: 'ok' })
    services.transferRemovedMemberAssets.mockClear()
    services.transferRemovedMemberAssets.mockResolvedValueOnce({ kind: 'ok' })
    const request = postForm({
      intent: 'remove-member',
      userId: 'workspace-removed-member',
      recipientUserId: 'owner',
    })
    const response = await action({
      request,
      context: routeContext({ user: viewer }),
      params: {},
      url: new URL(request.url),
      pattern: '/settings',
    })
    expect(services.transferRemovedMemberAssets).toHaveBeenCalledWith(
      {},
      viewer,
      'workspace-removed-member',
      'owner',
    )
    expect(response.data).toEqual({
      ok: true,
      code: 'removed',
      intent: 'remove-member',
    })
    expect(response.init?.status).toBe(200)
  })
  test.each([
    ['ok', 200, { ok: true, code: 'removed', intent: 'remove-member' }],
    ['not-found', 404, undefined],
  ])(
    'a removal that reports %s decides whether the transfer runs',
    async (kind, status, data) => {
      services.removeWorkspaceMember.mockResolvedValueOnce({ kind })
      services.transferRemovedMemberAssets.mockClear()
      services.transferRemovedMemberAssets.mockResolvedValueOnce({ kind: 'ok' })
      const request = postForm({
        intent: 'remove-member',
        userId: 'target',
        recipientUserId: 'owner',
      })
      const response = await action({
        request,
        context: routeContext({ user: viewer }),
        params: {},
        url: new URL(request.url),
        pattern: '/settings',
      })
      expect(services.transferRemovedMemberAssets).toHaveBeenCalledTimes(
        kind === 'ok' ? 1 : 0,
      )
      expect(response.init?.status).toBe(status)
      if (data) expect(response.data).toEqual(data)
      else expect(response.data).toMatchObject({ ok: false })
    },
  )
  test('returns an invalid result for missing owner input', async () => {
    const request = postForm({ intent: 'grant-admin' })
    const response = await action({
      request,
      context: routeContext({ user: viewer }),
      params: {},
      url: new URL(request.url),
      pattern: '/settings',
    })
    expect(response).toMatchObject({
      data: { ok: false, code: 'invalid', intent: 'grant-admin' },
      init: { status: 400 },
    })
  })
  test('a repeated recipient is invalid and removes no one', async () => {
    services.removeWorkspaceMember.mockClear()
    services.transferRemovedMemberAssets.mockClear()
    const response = await action(
      actionArgs({
        request: postForm([
          ['intent', 'remove-member'],
          ['userId', 'target'],
          ['recipientUserId', 'owner'],
          ['recipientUserId', 'admin'],
        ]),
        user: viewer,
      }),
    )
    expect(response).toMatchObject({
      data: { ok: false, code: 'invalid', intent: 'remove-member' },
      init: { status: 400 },
    })
    expect(services.removeWorkspaceMember).not.toHaveBeenCalled()
    expect(services.transferRemovedMemberAssets).not.toHaveBeenCalled()
  })
  test('choosing no recipient removes the member without a transfer', async () => {
    services.removeWorkspaceMember.mockResolvedValueOnce({ kind: 'ok' })
    services.transferRemovedMemberAssets.mockClear()
    const response = await action(
      actionArgs({
        request: postForm({
          intent: 'remove-member',
          userId: 'target',
          recipientUserId: NO_ASSET_TRANSFER,
        }),
        user: viewer,
      }),
    )
    expect(response).toMatchObject({
      data: { ok: true, code: 'removed', intent: 'remove-member' },
    })
    expect(services.transferRemovedMemberAssets).not.toHaveBeenCalled()
  })
  test.each([
    ['grant-admin', 'grantWorkspaceAdmin'],
    ['revoke-admin', 'revokeWorkspaceAdmin'],
    ['transfer-owner', 'transferWorkspaceOwner'],
    ['revoke-cli-sessions', 'revokeWorkspaceMemberCliSessions'],
  ])('%s dispatches to the phase-1 service', async (intent, service) => {
    services[service as keyof typeof services].mockResolvedValue({ kind: 'ok' })

    const response = await action(
      actionArgs({
        request: postForm({ intent, userId: 'target' }),
        user: viewer,
      }),
    )

    expect(response).toMatchObject({
      data: { ok: true, code: 'ok', intent },
      init: { status: 200 },
    })
    expect(services[service as keyof typeof services]).toHaveBeenCalledWith(
      {},
      viewer,
      'target',
    )
  })
})

describe('/settings rendered member management', () => {
  test.each([
    ['en', 'Owner', 'Admin'],
    ['ja', 'オーナー', '管理者'],
  ] as const)('renders %s role badges', (locale, ownerLabel, adminLabel) => {
    const html = renderPage({
      locale,
      currentUserRole: 'member',
      members: [
        member('owner', 'owner'),
        member('admin', 'admin'),
        member('member', 'member'),
      ],
    })

    expect(html).toContain(ownerLabel)
    expect(html).toContain(adminLabel)
  })

  test('an admin in an ownerless workspace keeps the Admin badge', () => {
    const html = renderPage({
      currentUserRole: 'admin',
      members: [member('admin', 'admin')],
    })
    expect(html).toContain('>Admin<')
    expect(html).not.toContain('>Owner<')
  })

  test('owner gets role controls for members and admins, but not self', () => {
    const html = renderPage({
      currentUserRole: 'owner',
      members: [
        member('owner', 'owner'),
        member('member', 'member'),
        member('admin', 'admin'),
      ],
    })

    expect(html.match(/Make admin/g)).toHaveLength(1)
    expect(html.match(/Remove admin/g)).toHaveLength(1)
    expect(html.match(/>Transfer ownership</g)).toHaveLength(2)
    expect(html.match(/aria-label="Member actions menu"/g)).toHaveLength(2)
    expect(html).toContain('Owner')
  })

  test('admin can remove an ordinary member but has no role mutation controls', () => {
    const html = renderPage({
      currentUserRole: 'admin',
      members: [member('admin', 'admin'), member('member', 'member')],
    })

    expect(html).toContain('Remove')
    expect(html).not.toContain('Make admin')
    expect(html).not.toContain('Remove admin')
    expect(html).not.toContain('Transfer ownership')
    expect(html).not.toContain('name="intent" value="grant-admin"')
    expect(html).not.toContain('name="intent" value="revoke-admin"')
    expect(html).not.toContain('name="intent" value="transfer-owner"')
    expect(html).toContain('Revoke CLI sessions')
  })

  test('CLI revoke is absent for admins and owners', () => {
    const html = renderPage({
      currentUserRole: 'owner',
      members: [member('owner', 'owner'), member('admin', 'admin')],
    })

    expect(html).not.toContain('Revoke CLI sessions')
    expect(html).not.toContain('name="intent" value="revoke-cli-sessions"')
  })

  test('member has no management menu or role guide section', () => {
    const html = renderPage({
      currentUserRole: 'member',
      members: [member('member', 'member'), member('other', 'member')],
    })

    expect(html).not.toContain('Member actions menu')
    expect(html).not.toContain('Role guides')
  })
})

describe('ownership transfer confirmation', () => {
  test.each([
    ['en', 'You will become an admin after this transfer.'],
    ['ja', '移譲すると、あなたはオーナーから管理者へ切り替わります。'],
  ] as const)('renders the %s ownership consequence', (locale, copy) => {
    const html = renderToStaticMarkup(
      <LocaleProvider locale={locale}>
        <RouterProvider
          router={createMemoryRouter([
            {
              path: '/',
              Component: function Confirmation() {
                const fetcher = useFetcher<typeof action>()
                return (
                  <MemberConfirmation
                    target={{
                      intent: 'transfer-owner',
                      member: member('target', 'member'),
                      triggerId: 'transfer',
                    }}
                    currentUser={member('owner', 'owner')}
                    hasMeetings={false}
                    close={() => {}}
                    fetcher={fetcher}
                  />
                )
              },
            },
          ])}
        />
      </LocaleProvider>,
    )

    expect(html).toContain(copy)
  })
})

describe('file handover confirmation', () => {
  test.each([
    ['remove-member', true],
    ['transfer-removed-assets', true],
    ['remove-member', false],
    ['transfer-removed-assets', false],
  ] as const)(
    '%s says that transcripts are deleted: %s',
    (intent, hasMeetings) => {
      const html = renderToStaticMarkup(
        <LocaleProvider locale="en">
          <RouterProvider
            router={createMemoryRouter([
              {
                path: '/',
                Component: function Confirmation() {
                  const fetcher = useFetcher<typeof action>()
                  return (
                    <MemberConfirmation
                      target={{
                        intent,
                        member: member('target', 'member'),
                        triggerId: 'transfer',
                      }}
                      currentUser={member('owner', 'owner')}
                      hasMeetings={hasMeetings}
                      close={() => {}}
                      fetcher={fetcher}
                    />
                  )
                },
              },
            ])}
          />
        </LocaleProvider>,
      )

      expect(html.includes('deleted and cannot be recovered')).toBe(hasMeetings)
    },
  )
})

describe('/settings/bots page', () => {
  function renderWithBots(bots: WorkspaceBotRow[]) {
    pageState.context = {
      kind: 'team',
      workspace: { id: 'workspace', name: 'Example', plan: 'team' },
      user: {
        id: 'owner',
        email: 'owner@example.com',
        name: 'owner',
        image: null,
      },
      currentUserIsAdmin: true,
      currentUserRole: 'owner',
    }
    const loaderData = {
      bots,
      botCreationEnabled: true,
      currentUser: {
        id: 'admin1',
        name: 'Admin',
        email: 'admin@example.test',
      },
    }
    return renderToStaticMarkup(
      <LocaleProvider locale="en">
        <RouterProvider
          router={createMemoryRouter([
            {
              path: '/',
              element: <BotsPage loaderData={loaderData} />,
            },
          ])}
        />
      </LocaleProvider>,
    )
  }

  const activeBot = {
    id: 'bot1',
    cancelable: false,
    name: 'Deploy bot',
    email: 'bot-abc@bots.artifactshare.invalid',
    botStoppedAt: null,
    credentialLive: true,
    lastUsedAt: '2026-07-01T00:00:00.000Z',
    autoStopAt: null,
    projectRoles: [],
    ownership: {
      state: 'owned' as const,
      owner: { id: 'admin1', name: 'Admin', email: 'admin@example.test' },
    },
    viewerCanControl: true,
  }

  test('shows every project the bot is in with its role and an archived marker', () => {
    const html = renderWithBots([
      {
        ...activeBot,
        projectRoles: [
          {
            id: 'proj1',
            name: 'Reports',
            role: 'contributor',
            archived: false,
          },
          { id: 'prj2', name: 'Management', role: 'viewer', archived: true },
        ],
      },
    ])
    expect(html).toContain('Reports')
    expect(html).toContain('Management')
    expect(html).toContain('Can post')
    expect(html).toContain('View only')
    expect(html).toContain('Archived')
  })

  test('a bot in no project says so', () => {
    expect(renderWithBots([activeBot])).toContain('Not in any project')
  })

  test('active bots render their status and actions, and not their address', () => {
    const html = renderWithBots([activeBot])
    expect(html).toContain('Active')
    expect(html).not.toContain('bot-abc@bots.artifactshare.invalid')
    expect(html).toContain('Actions for Deploy bot')
    expect(html).toContain('Stop')
    expect(html).toContain('Reissue token')
    expect(html).toContain('Change owner')
  })

  test('a bot noticed as unused says when it stops unless it is used', () => {
    const html = renderWithBots([
      { ...activeBot, autoStopAt: '2026-12-31T00:00:00.000Z' },
    ])
    expect(html).toContain('Last used')
    expect(html).toContain('Stops on')
    expect(renderWithBots([activeBot])).not.toContain('Stops on')
  })

  test('expired badge takes priority over active; stopped hides actions', () => {
    const expired = { ...activeBot, credentialLive: false }
    const expiredHtml = renderWithBots([expired])
    expect(expiredHtml).toContain('Credentials expired')
    expect(expiredHtml).not.toContain('Active')

    const stopped = {
      ...activeBot,
      botStoppedAt: '2026-08-01T00:00:00.000Z',
      credentialLive: false,
    }
    const stoppedHtml = renderWithBots([stopped])
    expect(stoppedHtml).toContain('Stopped')
    expect(stoppedHtml).not.toContain('>Reissue token<')
    // Stopped rows expose no stop/reissue buttons.
    expect(stoppedHtml).not.toContain('>team.bots.stop<')
  })
})
