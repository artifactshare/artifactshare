import { sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { LocaleProvider } from '~/hooks/use-t'
import { act, Profiler } from 'react'
import { createRoot } from 'react-dom/client'
import {
  createMemoryRouter,
  Outlet,
  RouterProvider,
  useLoaderData,
} from 'react-router'
import { expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { bindI18n } from '~/lib/i18n'
import type { WorkspaceLinkPolicy } from '~/lib/link-sharing-policy'
import ExternalAccessPage, { action as policyAction } from './external-access'
import '~/app.css'

const viewer = sessionUser({ id: 'owner' })

const services = vi.hoisted(() => ({
  previewWorkspaceExternalAccessPolicy: vi.fn(),
  updateWorkspaceExternalAccessPolicy: vi.fn(),
}))
vi.mock('~/modules/sharing', () => services)
vi.mock('~/services/db.server', () => ({ createDb: () => ({}) }))

function Page() {
  const policy = useLoaderData<WorkspaceLinkPolicy>()
  return <ExternalAccessPage loaderData={{ policy }} />
}

const unsavedIndicators = () =>
  page.getByText('Unsaved changes', { exact: true }).elements()

const savedStatus = () => page.getByText('Saved', { exact: true })

// These tests exercise native form submission/validation and Radix confirmation.
test('dirty toggles are discarded on navigation, retained on failure, and saved together on success', async () => {
  let policy: WorkspaceLinkPolicy = {
    plan: 'team',
    linkSharingEnabled: true,
    linkExpiryDefaultDays: 30,
    linkExpiryMaxDays: 90,
  }
  const submissions: FormData[] = []
  services.previewWorkspaceExternalAccessPolicy.mockResolvedValue({
    kind: 'preview',
    previousMaximumDays: 90,
    maximumDays: 90,
    shortenedLinkCount: 0,
  })
  services.updateWorkspaceExternalAccessPolicy.mockImplementation(
    (_db, _user, patch) => {
      if (submissions.length === 1) return { kind: 'forbidden' }
      policy = { ...policy, ...patch }
      return { kind: 'ok', policy, shortenedLinkCount: 0 }
    },
  )
  const router = createMemoryRouter(
    [
      {
        element: (
          <Outlet
            context={{ currentUserIsAdmin: true, currentUserRole: 'owner' }}
          />
        ),
        children: [
          {
            path: '/settings/external-access',
            Component: Page,
            loader: () => policy,
            action: async ({ request, params }) => {
              const form = await request.clone().formData()
              submissions.push(form)
              return policyAction({
                request,
                params,
                context: routeContext({ user: viewer }),
                url: new URL(request.url),
                pattern: '/settings/external-access',
              })
            },
          },
          { path: '/away', element: <p>Away</p> },
        ],
      },
    ],
    { initialEntries: ['/settings/external-access'] },
  )
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () =>
      root.render(
        <LocaleProvider locale="en">
          <RouterProvider router={router} />
        </LocaleProvider>,
      ),
    )
    const toggle = page.getByRole('checkbox', { name: /^Link sharing/ })
    await expect.element(toggle).toBeChecked()
    await expect
      .element(page.getByRole('checkbox', { name: /^External posting/ }))
      .not.toBeInTheDocument()
    await expect
      .element(
        page.getByText('All changes on this page require Save changes.', {
          exact: false,
        }),
      )
      .toBeVisible()
    await toggle.click()
    expect(unsavedIndicators()).toHaveLength(1)
    await act(async () => {
      await router.navigate('/away')
    })
    await expect.element(page.getByText('Away', { exact: true })).toBeVisible()
    await act(async () => {
      await router.navigate('/settings/external-access')
    })
    await expect.element(toggle).toBeChecked()
    await toggle.click()
    await page
      .getByRole('spinbutton', { name: 'Default expiration', exact: true })
      .fill('7')
    await page
      .getByRole('button', { name: 'Save changes', exact: true })
      .click()
    await expect.element(page.getByRole('alert')).toBeVisible()
    await expect.element(toggle).not.toBeChecked()
    await expect
      .element(
        page.getByRole('spinbutton', {
          name: 'Default expiration',
          exact: true,
        }),
      )
      .toHaveValue(7)
    expect(unsavedIndicators()).toHaveLength(1)
    await page
      .getByRole('button', { name: 'Save changes', exact: true })
      .click()
    await expect.element(savedStatus()).toBeVisible()
    await expect.element(page.getByRole('alert')).not.toBeInTheDocument()
    expect(unsavedIndicators()).toHaveLength(0)
    expect(policy).toMatchObject({
      linkSharingEnabled: false,
      linkExpiryDefaultDays: 7,
    })
    expect(submissions).toHaveLength(2)
    expect(submissions.map((form) => form.get('intent'))).toEqual([
      'update-external-access',
      'update-external-access',
    ])
  } finally {
    await act(async () => root.unmount())
    router.dispose()
    container.remove()
  }
})

test.each([
  [90, 1, 30],
  [null, 0, 30],
  [90, 2, 120],
] as const)(
  'maximum %s previews count %s, preserves dismissed edits and confirms the exact draft once',
  async (maximum, count, proposed) => {
    let policy: WorkspaceLinkPolicy = {
      plan: 'team',
      linkSharingEnabled: true,
      linkExpiryDefaultDays: 30,
      linkExpiryMaxDays: maximum,
    }
    const submissions: FormData[] = []
    let saveAttempts = 0
    let previewAttempts = 0
    services.previewWorkspaceExternalAccessPolicy.mockImplementation(
      (_db, _user, patch) => {
        if (saveAttempts >= 2) return { kind: 'forbidden' }
        if (proposed === 120) policy = { ...policy, linkExpiryMaxDays: 180 }
        if (
          !submissions.at(-1)?.has('confirmedMaximum') &&
          ++previewAttempts === 2
        )
          return { kind: 'forbidden' }
        return {
          kind: 'preview',
          previousMaximumDays: policy.linkExpiryMaxDays,
          maximumDays: patch.linkExpiryMaxDays,
          shortenedLinkCount: count,
        }
      },
    )
    services.updateWorkspaceExternalAccessPolicy.mockImplementation(
      (_db, _user, patch) => {
        if (++saveAttempts === 1) return { kind: 'forbidden' }
        policy = { ...policy, ...patch }
        return { kind: 'ok', policy, shortenedLinkCount: count }
      },
    )
    let releasePreviewReload!: () => void
    const previewReload = new Promise<void>((resolve) => {
      releasePreviewReload = resolve
    })
    const router = createMemoryRouter(
      [
        {
          element: (
            <Outlet
              context={{ currentUserIsAdmin: true, currentUserRole: 'owner' }}
            />
          ),
          children: [
            {
              path: '/settings/external-access',
              Component: Page,
              loader: async () => {
                if (submissions.length === 1) await previewReload
                return policy
              },
              action: async ({ request, params }) => {
                const form = await request.clone().formData()
                submissions.push(form)
                return policyAction({
                  request,
                  params,
                  context: routeContext({ user: viewer }),
                  url: new URL(request.url),
                  pattern: '/settings/external-access',
                })
              },
            },
          ],
        },
      ],
      { initialEntries: ['/settings/external-access'] },
    )
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () =>
        root.render(
          <LocaleProvider locale="en">
            <RouterProvider router={router} />
          </LocaleProvider>,
        ),
      )
      await page.getByRole('checkbox', { name: /^Link sharing/ }).click()
      if (maximum === null)
        await page
          .getByRole('checkbox', { name: 'No limit', exact: true })
          .click()
      const maxInput = page.getByRole('spinbutton', {
        name: 'Maximum expiration',
        exact: true,
      })
      await maxInput.fill(String(proposed))
      await page
        .getByRole('button', { name: 'Save changes', exact: true })
        .click()
      const dialog = page.getByRole('alertdialog')
      await expect
        .element(dialog)
        .toMatchTextContent(
          new RegExp(
            count === 0
              ? 'No existing links are affected right now'
              : `${count} existing link${count === 1 ? '' : 's'} will be shortened to ${proposed} days`,
          ),
        )
      expect(submissions.map((form) => form.get('intent'))).toEqual([
        'update-external-access',
      ])
      const confirm = dialog.getByRole('button', {
        name:
          count === 0
            ? 'Save changes'
            : `Shorten ${count} link${count === 1 ? '' : 's'}`,
        exact: true,
      })
      await expect.element(confirm).toBeEnabled()
      releasePreviewReload()
      expect(confirm.element().className.includes('bg-destructive')).toBe(
        count > 0,
      )
      // Observe the native exit animation, before Radix removes the content.
      const content = dialog.element()
      const originalText = content.textContent
      const closingText: (string | null)[] = []
      const observer = new MutationObserver(() => {
        if (content.getAttribute('data-state') === 'closed')
          closingText.push(content.textContent)
      })
      observer.observe(content, {
        attributes: true,
        childList: true,
        subtree: true,
      })
      try {
        await dialog
          .getByRole('button', { name: 'Keep editing', exact: true })
          .click()
        await expect.element(dialog).not.toBeInTheDocument()
        expect(closingText.length).toBeGreaterThan(0)
        expect(closingText.every((text) => text === originalText)).toBe(true)
      } finally {
        observer.disconnect()
      }
      await expect.element(maxInput).toHaveValue(proposed)
      await maxInput.fill(String(proposed + 10))
      await page
        .getByRole('button', { name: 'Save changes', exact: true })
        .click()
      await expect.element(page.getByRole('alert')).toBeVisible()
      await expect.element(dialog).not.toBeInTheDocument()
      await page
        .getByRole('button', { name: 'Save changes', exact: true })
        .click()
      await expect
        .element(dialog)
        .toMatchTextContent(new RegExp(`${proposed + 10} days`))
      await confirm.click()
      await expect.element(dialog.getByRole('alert')).toBeVisible()
      expect(document.querySelectorAll('[role="alert"]')).toHaveLength(1)
      await confirm.click()
      await expect.element(dialog).not.toBeInTheDocument()
      expect(submissions.map((form) => form.get('intent'))).toEqual(
        Array(5).fill('update-external-access'),
      )
      expect(
        submissions.slice(0, 3).map((form) => form.has('confirmedMaximum')),
      ).toEqual([false, false, false])
      expect(submissions[3]!.get('maxDays')).toBe(String(proposed + 10))
      expect(submissions[3]!.get('confirmedMaximum')).toBe(
        String(proposed + 10),
      )
      expect(submissions[3]!.get('confirmedPreviousMaximum')).toBe(
        String(proposed === 120 ? 180 : maximum),
      )
      expect(submissions[3]!.getAll('linkSharingEnabled')).toEqual(['false'])
      expect(policy.linkExpiryMaxDays).toBe(proposed + 10)
      await maxInput.fill('30')
      await page
        .getByRole('button', { name: 'Save changes', exact: true })
        .click()
      await expect.element(page.getByRole('alert')).toBeVisible()
      await expect.element(dialog).not.toBeInTheDocument()
      expect(submissions.at(-1)?.get('intent')).toBe('update-external-access')
      expect(submissions.at(-1)?.has('confirmedMaximum')).toBe(false)
    } finally {
      releasePreviewReload()
      await act(async () => root.unmount())
      router.dispose()
      container.remove()
    }
  },
)

test('invalid or refused preview cannot save and a later non-reduction bypasses confirmation', async () => {
  const policy: WorkspaceLinkPolicy = {
    plan: 'team',
    linkSharingEnabled: true,
    linkExpiryDefaultDays: 30,
    linkExpiryMaxDays: 90,
  }
  const submissions: string[] = []
  services.previewWorkspaceExternalAccessPolicy.mockResolvedValue({
    kind: 'forbidden',
  })
  const router = createMemoryRouter(
    [
      {
        element: (
          <Outlet
            context={{ currentUserIsAdmin: true, currentUserRole: 'owner' }}
          />
        ),
        children: [
          {
            path: '/settings/external-access',
            Component: Page,
            loader: () => policy,
            action: async ({ request, params }) => {
              const form = await request.clone().formData()
              submissions.push(String(form.get('intent')))
              return policyAction({
                request,
                params,
                context: routeContext({ user: viewer }),
                url: new URL(request.url),
                pattern: '/settings/external-access',
              })
            },
          },
        ],
      },
    ],
    { initialEntries: ['/settings/external-access'] },
  )
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () =>
      root.render(
        <LocaleProvider locale="en">
          <RouterProvider router={router} />
        </LocaleProvider>,
      ),
    )
    const maxInput = page.getByRole('spinbutton', {
      name: 'Maximum expiration',
      exact: true,
    })
    const save = page.getByRole('button', { name: 'Save changes', exact: true })
    await maxInput.fill('0')
    await save.click()
    await expect
      .element(maxInput)
      .toHaveAccessibleDescription(/Enter a whole number from 1 to 365\./)
    expect(submissions).toEqual([])
    await maxInput.fill('30')
    await save.click()
    await expect.element(page.getByRole('alert')).toBeVisible()
    await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument()
    expect(submissions).toEqual(['update-external-access'])
    expect(services.updateWorkspaceExternalAccessPolicy).not.toHaveBeenCalled()
    services.previewWorkspaceExternalAccessPolicy.mockResolvedValue({
      kind: 'preview',
      previousMaximumDays: 90,
      maximumDays: 120,
      shortenedLinkCount: 0,
    })
    services.updateWorkspaceExternalAccessPolicy.mockResolvedValue({
      kind: 'ok',
      policy,
      shortenedLinkCount: 0,
    })
    await maxInput.fill('120')
    await save.click()
    await expect.element(savedStatus()).toBeVisible()
    expect(submissions).toEqual([
      'update-external-access',
      'update-external-access',
    ])
    expect(services.updateWorkspaceExternalAccessPolicy).toHaveBeenCalledOnce()
    await expect.element(page.getByRole('alertdialog')).not.toBeInTheDocument()
  } finally {
    await act(async () => root.unmount())
    router.dispose()
    container.remove()
  }
})

// The redirect retains fetcher data when loader values do not change. Exercise
// the real router and form so a remount cannot conceal the stale result.
test('successful recovery with unchanged persisted values clears the previous save error', async () => {
  const policy: WorkspaceLinkPolicy = {
    plan: 'team',
    linkSharingEnabled: true,
    linkExpiryDefaultDays: 30,
    linkExpiryMaxDays: 90,
  }
  const submissions: FormData[] = []
  services.previewWorkspaceExternalAccessPolicy.mockImplementation(
    (_db, _user, patch) =>
      patch.linkExpiryDefaultDays > 50
        ? { kind: 'invalid-policy' }
        : {
            kind: 'preview',
            previousMaximumDays: 90,
            maximumDays: 90,
            shortenedLinkCount: 0,
          },
  )
  services.updateWorkspaceExternalAccessPolicy.mockResolvedValue({
    kind: 'ok',
    policy,
    shortenedLinkCount: 0,
  })
  const router = createMemoryRouter(
    [
      {
        element: (
          <Outlet
            context={{ currentUserIsAdmin: true, currentUserRole: 'owner' }}
          />
        ),
        children: [
          {
            path: '/settings/external-access',
            Component: Page,
            loader: () => policy,
            action: async ({ request, params }) => {
              const form = await request.clone().formData()
              submissions.push(form)
              return policyAction({
                request,
                params,
                context: routeContext({ user: viewer }),
                url: new URL(request.url),
                pattern: '/settings/external-access',
              })
            },
          },
        ],
      },
    ],
    { initialEntries: ['/settings/external-access'] },
  )
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () =>
      root.render(
        <LocaleProvider locale="en">
          <RouterProvider router={router} />
        </LocaleProvider>,
      ),
    )
    const defaultDays = page.getByRole('spinbutton', {
      name: 'Default expiration',
      exact: true,
    })
    const save = page.getByRole('button', { name: 'Save changes', exact: true })
    await defaultDays.fill('60')
    await save.click()
    await expect
      .element(page.getByRole('alert'))
      .toHaveTextContent(bindI18n('en').t('team.status.invalidPolicy'))
    await defaultDays.fill('30')
    await save.click()
    await expect.element(savedStatus()).toBeVisible()
    await expect.element(save).not.toHaveAttribute('aria-disabled')
    await expect.element(page.getByRole('alert')).not.toBeInTheDocument()
    await expect.element(defaultDays).toHaveValue(30)
    expect(submissions.map((form) => form.get('defaultDays'))).toEqual([
      '60',
      '30',
    ])
    // A new failure with the same kind must still be shown after recovery.
    await defaultDays.fill('60')
    await save.click()
    await expect
      .element(page.getByRole('alert'))
      .toHaveTextContent(bindI18n('en').t('team.status.invalidPolicy'))
  } finally {
    await act(async () => root.unmount())
    router.dispose()
    container.remove()
  }
})

// Hydrated native action data must join the real form/Radix lifecycle.
test.each(['preview', 'forbidden'] as const)(
  'native %s retains the draft and starts a fresh confirmation',
  async (kind) => {
    const policy: WorkspaceLinkPolicy = {
      plan: 'team',
      linkSharingEnabled: true,
      linkExpiryDefaultDays: 30,
      linkExpiryMaxDays: 90,
    }
    const draft = {
      defaultDays: '7',
      maxDays: '30',
      defaultUnlimited: false,
      maxUnlimited: false,
      linkSharingEnabled: false,
    }
    const previewResult = {
      ok: true,
      intent: 'preview-external-access',
      code: 'preview',
      previousMaximumDays: 90,
      maximumDays: 30,
      shortenedLinkCount: 2,
      draft,
      resume: 'linkSharing',
    }
    const submissions: FormData[] = []
    services.previewWorkspaceExternalAccessPolicy.mockResolvedValue({
      kind: 'preview',
      previousMaximumDays: 90,
      maximumDays: 30,
      shortenedLinkCount: 2,
    })
    services.updateWorkspaceExternalAccessPolicy.mockResolvedValue({
      kind: 'ok',
      policy,
      shortenedLinkCount: 2,
    })
    const router = createMemoryRouter(
      [
        {
          element: (
            <Outlet
              context={{ currentUserIsAdmin: true, currentUserRole: 'owner' }}
            />
          ),
          children: [
            {
              id: 'settings',
              path: '/settings/external-access',
              element: <ExternalAccessPage loaderData={{ policy }} />,
              action: async ({ request, params }) => {
                const form = await request.clone().formData()
                submissions.push(form)
                return policyAction({
                  request,
                  params,
                  context: routeContext({ user: viewer }),
                  url: new URL(request.url),
                  pattern: '/settings/external-access',
                })
              },
            },
          ],
        },
      ],
      {
        initialEntries: ['/settings/external-access'],
        hydrationData: {
          actionData: {
            settings:
              kind === 'preview'
                ? previewResult
                : {
                    ok: false,
                    code: kind,
                    intent: 'update-external-access',
                    draft,
                  },
          },
        },
      },
    )
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () =>
        root.render(
          <LocaleProvider locale="en">
            <RouterProvider router={router} />
          </LocaleProvider>,
        ),
      )
      const dialog = page.getByRole('alertdialog')
      if (kind === 'forbidden') {
        await expect.element(page.getByRole('alert')).toBeVisible()
        await page
          .getByRole('button', { name: 'Save changes', exact: true })
          .click()
      }
      await expect
        .element(dialog)
        .toMatchTextContent(/2 existing links will be shortened to 30 days/)
      await expect.element(dialog.getByRole('alert')).not.toBeInTheDocument()
      await dialog
        .getByRole('button', { name: 'Shorten 2 links', exact: true })
        .click()
      await expect.element(savedStatus()).toBeVisible()
      await expect.element(dialog).not.toBeInTheDocument()
      const saved = submissions.at(-1)
      expect(saved?.get('intent')).toBe('update-external-access')
      expect(saved?.get('defaultDays')).toBe('7')
      expect(saved?.get('maxDays')).toBe('30')
      expect(saved?.getAll('linkSharingEnabled')).toEqual(['false'])
      expect(saved?.get('confirmedPreviousMaximum')).toBe('90')
      expect(saved?.get('confirmedMaximum')).toBe('30')
      if (kind === 'preview') expect(saved?.get('resume')).toBe('linkSharing')
      expect(submissions).toHaveLength(kind === 'preview' ? 1 : 2)
    } finally {
      await act(async () => root.unmount())
      router.dispose()
      container.remove()
    }
  },
)

// The real router and Radix exit animation expose duplicate alerts during dismissal.
test.each([30, 90])(
  'server maximum %s controls confirmation and failed-save dismissal ends the attempt',
  async (storedMaximum) => {
    const policy: WorkspaceLinkPolicy = {
      plan: 'team',
      linkSharingEnabled: true,
      linkExpiryDefaultDays: 30,
      linkExpiryMaxDays: 90,
    }
    const submissions: string[] = []
    const readOnlyWhileSaving: boolean[] = []
    services.previewWorkspaceExternalAccessPolicy.mockResolvedValue({
      kind: 'preview',
      previousMaximumDays: storedMaximum,
      maximumDays: 60,
      shortenedLinkCount: 0,
    })
    services.updateWorkspaceExternalAccessPolicy.mockResolvedValue({
      kind: 'forbidden',
    })
    const router = createMemoryRouter(
      [
        {
          element: (
            <Outlet
              context={{ currentUserIsAdmin: true, currentUserRole: 'owner' }}
            />
          ),
          children: [
            {
              path: '/settings/external-access',
              Component: Page,
              loader: () => policy,
              action: async ({ request, params }) => {
                const form = await request.clone().formData()
                submissions.push(String(form.get('intent')))
                return policyAction({
                  request,
                  params,
                  context: routeContext({ user: viewer }),
                  url: new URL(request.url),
                  pattern: '/settings/external-access',
                })
              },
            },
          ],
        },
      ],
      { initialEntries: ['/settings/external-access'] },
    )
    const container = document.createElement('div')
    document.body.appendChild(container)
    const root = createRoot(container)
    try {
      await act(async () =>
        root.render(
          <LocaleProvider locale="en">
            <Profiler
              id="external-access"
              onRender={() => {
                // Observe every committed frame of the save, which the server
                // completes in one request once the change is not a reduction.
                if (
                  storedMaximum === 30 &&
                  container.querySelector(
                    '#save-external-access[aria-disabled="true"]',
                  )
                ) {
                  const maximum = container.querySelector<HTMLInputElement>(
                    'input[name="maxDays"]',
                  )
                  if (!maximum) throw new Error('Maximum expiration is missing')
                  readOnlyWhileSaving.push(maximum.readOnly)
                }
              }}
            >
              <RouterProvider router={router} />
            </Profiler>
          </LocaleProvider>,
        ),
      )
      await page
        .getByRole('spinbutton', { name: 'Maximum expiration', exact: true })
        .fill('60')
      await page
        .getByRole('button', { name: 'Save changes', exact: true })
        .click()
      const dialog = page.getByRole('alertdialog')
      if (storedMaximum === 90) {
        await expect.element(dialog).toBeVisible()
        expect(submissions).toEqual(['update-external-access'])
        await dialog
          .getByRole('button', { name: 'Save changes', exact: true })
          .click()
        await expect.element(dialog.getByRole('alert')).toBeVisible()
        const closingAlertCounts: number[] = []
        const content = dialog.element()
        const observer = new MutationObserver(() => {
          if (content.getAttribute('data-state') === 'closed')
            closingAlertCounts.push(
              document.querySelectorAll('[role="alert"]').length,
            )
        })
        observer.observe(document.body, {
          attributes: true,
          childList: true,
          subtree: true,
        })
        try {
          await dialog
            .getByRole('button', { name: 'Keep editing', exact: true })
            .click()
          await expect.element(dialog).not.toBeInTheDocument()
          // The failure stays in the closing dialog and is never duplicated;
          // dismissing ends the attempt, so the form does not repeat it.
          expect(closingAlertCounts[0]).toBe(1)
          expect(closingAlertCounts.every((count) => count <= 1)).toBe(true)
          expect(document.querySelectorAll('[role="alert"]')).toHaveLength(0)
        } finally {
          observer.disconnect()
        }
      }
      if (storedMaximum === 30)
        await expect.element(page.getByRole('alert')).toBeVisible()
      else expect(document.querySelectorAll('[role="alert"]')).toHaveLength(0)
      if (storedMaximum === 30) {
        expect(readOnlyWhileSaving.length).toBeGreaterThan(0)
        expect(readOnlyWhileSaving.every(Boolean)).toBe(true)
      }
      await expect.element(dialog).not.toBeInTheDocument()
      expect(submissions).toEqual(
        Array(storedMaximum === 30 ? 1 : 2).fill('update-external-access'),
      )
      await expect
        .element(
          page.getByRole('spinbutton', {
            name: 'Maximum expiration',
            exact: true,
          }),
        )
        .toHaveValue(60)
    } finally {
      await act(async () => root.unmount())
      router.dispose()
      container.remove()
    }
  },
)

// Radix's hidden input must preserve the native FormData contract, while the
// visible control supports label and keyboard activation in the real form.
test('product checkboxes preserve checked, unchecked, disabled and coupled expiry values', async () => {
  const policy: WorkspaceLinkPolicy = {
    plan: 'team',
    linkSharingEnabled: true,
    linkExpiryDefaultDays: 30,
    linkExpiryMaxDays: null,
  }
  const router = createMemoryRouter([
    {
      element: (
        <Outlet
          context={{ currentUserIsAdmin: true, currentUserRole: 'owner' }}
        />
      ),
      children: [
        { path: '/', element: <ExternalAccessPage loaderData={{ policy }} /> },
      ],
    },
  ])
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () =>
      root.render(
        <LocaleProvider locale="en">
          <RouterProvider router={router} />
        </LocaleProvider>,
      ),
    )
    const maximum = page.getByRole('checkbox', {
      name: 'No limit',
      exact: true,
    })
    const defaultUnlimited = page.getByRole('checkbox', {
      name: 'No expiration',
      exact: true,
    })
    await expect.element(maximum).toBeChecked()
    const form = maximum.element().closest('form')!
    const values = () => new FormData(form)
    expect(values().get('maxUnlimited')).toBe('true')
    expect(values().has('maxDays')).toBe(false)
    await defaultUnlimited.click()
    await expect.element(defaultUnlimited).toBeChecked()
    expect(values().get('defaultUnlimited')).toBe('true')
    expect(values().has('defaultDays')).toBe(false)
    await maximum.click()
    await expect.element(maximum).not.toBeChecked()
    await expect.element(defaultUnlimited).not.toBeChecked()
    await expect.element(defaultUnlimited).toBeDisabled()
    await expect
      .element(defaultUnlimited)
      .toHaveAccessibleDescription('Available when the maximum is No limit.')
    expect(values().has('maxUnlimited')).toBe(false)
    expect(values().has('defaultUnlimited')).toBe(false)
    expect(values().get('defaultDays')).toBe('30')
    const sharing = page.getByRole('checkbox', { name: /^Link sharing/ })
    expect(values().getAll('linkSharingEnabled')).toEqual(['false', 'true'])
    const label = sharing.element().closest('label')!
    await page
      .getByText(label.querySelector('strong')!.textContent!, { exact: true })
      .click()
    await expect.element(sharing).not.toBeChecked()
    expect(values().getAll('linkSharingEnabled')).toEqual(['false'])
    await sharing.click()
    await expect.element(sharing).toBeChecked()
    await userEvent.keyboard(' ')
    await expect.element(sharing).not.toBeChecked()
    expect(values().getAll('linkSharingEnabled')).toEqual(['false'])
  } finally {
    await act(async () => root.unmount())
    router.dispose()
    container.remove()
  }
})

test('permission-disabled product checkboxes retain their state and submit no values', async () => {
  const policy: WorkspaceLinkPolicy = {
    plan: 'team',
    linkSharingEnabled: true,
    linkExpiryDefaultDays: null,
    linkExpiryMaxDays: null,
  }
  const router = createMemoryRouter([
    {
      element: (
        <Outlet
          context={{ currentUserIsAdmin: false, currentUserRole: 'member' }}
        />
      ),
      children: [
        { path: '/', element: <ExternalAccessPage loaderData={{ policy }} /> },
      ],
    },
  ])
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () =>
      root.render(
        <LocaleProvider locale="en">
          <RouterProvider router={router} />
        </LocaleProvider>,
      ),
    )
    const controls = container.querySelectorAll<HTMLButtonElement>(
      '[data-slot="checkbox"]',
    )
    expect(controls).toHaveLength(3)
    const values = new FormData(controls[0]!.closest('form')!)
    for (const control of controls) {
      expect(control.disabled).toBe(true)
      expect(control.getAttribute('aria-checked')).toBe('true')
      expect(values.has(control.dataset.policyControl!)).toBe(false)
    }
  } finally {
    await act(async () => root.unmount())
    router.dispose()
    container.remove()
  }
})

test('resuming link sharing posts only the resume and keeps unsaved expiry edits', async () => {
  let policy: WorkspaceLinkPolicy = {
    plan: 'plus',
    linkSharingEnabled: false,
    linkExpiryDefaultDays: 7,
    linkExpiryMaxDays: 30,
  }
  const submissions: FormData[] = []
  let releaseResume!: () => void
  const resumeHeld = new Promise<void>((resolve) => {
    releaseResume = resolve
  })
  services.previewWorkspaceExternalAccessPolicy.mockResolvedValue({
    kind: 'preview',
    previousMaximumDays: 30,
    maximumDays: 30,
    shortenedLinkCount: 0,
  })
  services.updateWorkspaceExternalAccessPolicy.mockImplementation(
    (_db, _user, patch) => {
      policy = { ...policy, ...patch }
      return { kind: 'ok', policy, shortenedLinkCount: 0 }
    },
  )
  const router = createMemoryRouter(
    [
      {
        element: (
          <Outlet
            context={{ currentUserIsAdmin: true, currentUserRole: 'owner' }}
          />
        ),
        children: [
          {
            path: '/settings/external-access',
            Component: Page,
            loader: () => policy,
            action: async ({ request, params }) => {
              const form = await request.clone().formData()
              submissions.push(form)
              if (form.get('intent') === 'resume-link-sharing') await resumeHeld
              return policyAction({
                request,
                params,
                context: routeContext({ user: viewer }),
                url: new URL(request.url),
                pattern: '/settings/external-access',
              })
            },
          },
        ],
      },
    ],
    { initialEntries: ['/settings/external-access'] },
  )
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () =>
      root.render(
        <LocaleProvider locale="en">
          <RouterProvider router={router} />
        </LocaleProvider>,
      ),
    )
    const maxInput = page.getByRole('spinbutton', {
      name: 'Maximum expiration',
      exact: true,
    })
    await maxInput.fill('20')
    expect(unsavedIndicators()).toHaveLength(1)
    const resume = page.getByRole('button', {
      name: 'Resume link sharing',
      exact: true,
    })
    await resume.click()
    await expect
      .element(page.getByRole('button', { name: 'Resuming…', exact: true }))
      .toHaveAttribute('aria-disabled', 'true')
    await expect
      .element(page.getByRole('status').filter({ hasText: 'Resuming…' }))
      .toBeInTheDocument()
    await userEvent.keyboard('{Enter}')
    expect(submissions).toHaveLength(1)
    releaseResume()
    const enabled = page.getByText(
      'The Plus plan lets you choose link sharing for each file.',
      { exact: true },
    )
    await expect.element(enabled).toHaveFocus()
    expect(container.querySelector('#resume-linkSharing')).toBeNull()
    expect(submissions.map((form) => [...form.keys()])).toEqual([['intent']])
    expect(submissions[0]!.get('intent')).toBe('resume-link-sharing')
    expect(services.updateWorkspaceExternalAccessPolicy).toHaveBeenCalledWith(
      {},
      viewer,
      { linkSharingEnabled: true },
    )
    expect(policy.linkExpiryMaxDays).toBe(30)
    await expect.element(maxInput).toHaveValue(20)
    expect(unsavedIndicators()).toHaveLength(1)
    expect(savedStatus().elements()).toHaveLength(0)
    await maxInput.click()
    await userEvent.keyboard('{Enter}')
    await expect.element(savedStatus()).toBeVisible()
    expect(submissions).toHaveLength(2)
    expect(submissions.at(-1)?.get('intent')).toBe('update-external-access')
    expect(submissions.at(-1)?.get('maxDays')).toBe('20')
  } finally {
    releaseResume()
    await act(async () => root.unmount())
    router.dispose()
    container.remove()
  }
})
