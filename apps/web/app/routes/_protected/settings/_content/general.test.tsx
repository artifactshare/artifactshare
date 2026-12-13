import { renderToStaticMarkup } from 'react-dom/server'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { describe, expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { actionArgs, loaderArgs } from '~/test/route-args'
import { serviceCallValues } from '~/test/service-call'
import { isInterruptedRequest } from '~/lib/interrupted-submission'

vi.mock('cloudflare:workers', () => ({ env: {} }))

const services = vi.hoisted(() => ({
  updateWorkspaceName: vi.fn(),
  loadWorkspaceOwner: vi.fn(),
}))
vi.mock('~/services/db.server', () => ({ createDb: () => ({}) }))
vi.mock('~/modules/membership', () => services)
import { action, clientAction, loader, default as GeneralPage } from './general'

const viewer = sessionUser({ id: 'user', workspaceId: 'workspace' })

function postForm(fields: Record<string, string>) {
  return new Request('https://artifactshare.com/settings/general', {
    method: 'POST',
    body: new URLSearchParams(fields),
  })
}

function renderPage(currentUserIsAdmin: boolean, hasOwner = true) {
  const context = {
    workspace: { name: 'Example' },
    currentUserIsAdmin,
    currentUserRole: 'admin',
  }
  const router = createMemoryRouter([
    {
      element: <Outlet context={context} />,
      children: [
        {
          path: '/',
          element: (
            <GeneralPage
              loaderData={{
                owner: hasOwner
                  ? {
                      id: 'owner',
                      name: 'Owner',
                      email: 'owner@example.com',
                      image: null,
                    }
                  : null,
              }}
            />
          ),
        },
      ],
    },
  ])
  try {
    return renderToStaticMarkup(<RouterProvider router={router} />)
  } finally {
    router.dispose()
  }
}

test('reads the workspace owner', async () => {
  const owner = {
    id: 'owner',
    name: 'Owner',
    email: 'owner@example.com',
    image: null,
  }
  services.loadWorkspaceOwner.mockResolvedValue(owner)
  const result = await loader(
    loaderArgs({
      user: viewer,
      url: 'https://artifactshare.com/settings/general',
    }),
  )
  expect(result).toEqual({ owner })
  expect(
    serviceCallValues(services.loadWorkspaceOwner.mock.calls[0]!),
  ).toContain('workspace')
})

describe('/settings/general action', () => {
  test.each(['ok', 'forbidden', 'invalid'] as const)(
    'returns the %s submission result',
    async (kind) => {
      if (kind !== 'invalid')
        services.updateWorkspaceName.mockResolvedValue({ kind })
      const response = await action(
        actionArgs({
          user: viewer,
          request: postForm(
            kind === 'invalid'
              ? { intent: 'wrong' }
              : {
                  intent: 'update-workspace-name',
                  workspaceName: 'New name',
                },
          ),
        }),
      )
      expect(response.data).toEqual({
        ok: kind === 'ok',
        code: kind,
        intent: kind === 'invalid' ? 'wrong' : 'update-workspace-name',
      })
      expect(response.init?.status).toBe(
        kind === 'ok' ? 200 : kind === 'forbidden' ? 403 : 400,
      )
    },
  )

  test.each([
    ['an empty name', '', 'team.workspace.name.required'],
    ['a name of spaces only', '   ', 'team.workspace.name.required'],
    [
      'a name over 100 characters',
      'x'.repeat(101),
      'team.workspace.name.tooLong',
    ],
  ])(
    'reports %s on the name field without saving',
    async (_, workspaceName, key) => {
      services.updateWorkspaceName.mockClear()
      const response = await action(
        actionArgs({
          user: viewer,
          request: postForm({ intent: 'update-workspace-name', workspaceName }),
        }),
      )
      expect(response.init?.status).toBe(400)
      expect(response.data).toMatchObject({
        intent: 'update-workspace-name',
        result: { error: { fieldErrors: { workspaceName: [key] } } },
      })
      expect(services.updateWorkspaceName).not.toHaveBeenCalled()
    },
  )

  test('a server TypeError while saving reaches the error boundary instead of the dropped-connection message', async () => {
    const fault = new TypeError(
      "Cannot read properties of undefined (reading 'id')",
    )
    services.updateWorkspaceName.mockRejectedValueOnce(fault)
    const args = actionArgs({
      user: viewer,
      request: postForm({
        intent: 'update-workspace-name',
        workspaceName: 'New name',
      }),
    })
    const thrown = await clientAction({
      ...args,
      serverAction: () => action(args),
    } as unknown as Parameters<typeof clientAction>[0]).catch(
      (error: unknown) => error,
    )
    expect(thrown).not.toBeInstanceOf(TypeError)
    expect(thrown).toMatchObject({ message: fault.message, cause: fault })
    expect(isInterruptedRequest(thrown)).toBe(false)
  })

  test('a lost connection while saving keeps the name with the dropped-connection message', async () => {
    const args = actionArgs({
      user: viewer,
      request: postForm({
        intent: 'update-workspace-name',
        workspaceName: 'New name',
      }),
    })
    const answer = await clientAction({
      ...args,
      serverAction: () => Promise.reject(new TypeError('Failed to fetch')),
    } as unknown as Parameters<typeof clientAction>[0])
    expect(answer).toMatchObject({
      init: { status: 409 },
      data: {
        intent: 'update-workspace-name',
        result: {
          error: { formErrors: ['settings.submissionInterrupted'] },
          submission: { payload: { workspaceName: 'New name' } },
        },
      },
    })
  })

  test('saves the trimmed name', async () => {
    services.updateWorkspaceName.mockClear()
    services.updateWorkspaceName.mockResolvedValue({ kind: 'ok' })
    await action(
      actionArgs({
        user: viewer,
        request: postForm({
          intent: 'update-workspace-name',
          workspaceName: '  New name  ',
        }),
      }),
    )
    expect(
      serviceCallValues(services.updateWorkspaceName.mock.calls[0]!),
    ).toContain('New name')
  })
})

describe('/settings/general rendered page', () => {
  test('disables workspace name controls for non-admins', () => {
    const html = renderPage(false)
    expect(html).toMatch(/id="workspace-name"[^>]*disabled/)
    expect(html).toMatch(/type="submit"[^>]*disabled/)
    expect(html).not.toContain('Role guides')
  })

  test('shows an empty owner section when the workspace is ownerless', () => {
    const html = renderPage(true, false)
    expect(html).toContain('Workspace owner')
    expect(html).not.toContain('owner@example.com')
    expect(renderPage(true)).toContain('owner@example.com')
  })

  test('orders display name, owner, and role guides for admins', () => {
    const html = renderPage(true)
    expect(html.indexOf('Display name')).toBeLessThan(
      html.indexOf('Workspace owner'),
    )
    expect(html.indexOf('Workspace owner')).toBeLessThan(
      html.indexOf('Role guides'),
    )
  })

  test('keeps analytics outside General for non-admins', () => {
    // Consent is a per-browser personal setting, so it must render for
    // non-admins too (unlike the workspace-name / role-guide sections).
    const html = renderPage(false)
    expect(html).not.toContain('<h2>Analytics</h2>')
    expect(html).toContain('Workspace owner')
  })
})
