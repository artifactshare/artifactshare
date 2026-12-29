import { LocaleProvider } from '~/hooks/use-t'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import { AvatarMenu } from './avatar-menu'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import { ViewerFixture } from '~/routes/dev.scenarios.$scenario/+components/viewer-fixture'
import { AppTopbar } from './app-topbar'
import { bindI18n } from '~/lib/i18n'
import '~/app.css'

const ja = bindI18n('ja')
const receivedEmpty = ja.t('accessRequests.receivedEmpty')

// Radix slides the sheet in; its position is only measurable once the
// animation it starts on mount has finished. A cancelled animation is no
// longer running either, so settled (not fulfilled) is the condition.
async function openedSheet() {
  const sheet = page.getByRole('dialog', {
    name: ja.t('accessRequests.title'),
  })
  await expect.element(sheet).toBeVisible()
  const element = sheet.element()
  await Promise.allSettled(
    element
      .getAnimations({ subtree: true })
      .map((animation) => animation.finished),
  )
  return element as HTMLElement
}

const submitMock = vi.hoisted(() => vi.fn())
const navigateMock = vi.hoisted(() => vi.fn())

vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router')>()),
  useFetcher: () => ({ formData: null, submit: submitMock }),
  useNavigate: () => navigateMock,
  useRouteLoaderData: () => ({
    appTheme: 'system',
    accessRequestNotice: { count: 0 },
  }),
}))

vi.mock('~/components/app/analytics-consent-provider', () => ({
  useAnalyticsConsent: () => ({ openBanner: vi.fn() }),
}))

let root: Root | undefined
const originalUrl = window.location.href
const originalState = window.history.state

afterEach(() => {
  root?.unmount()
  root = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
  navigateMock.mockReset()
  window.history.replaceState(originalState, '', originalUrl)
})

describe('AvatarMenu access requests', () => {
  test.each([
    { name: 'app avatar', variant: undefined, accessRequestsTopbar: undefined },
    {
      name: 'viewer-styled avatar in an app-height error topbar',
      variant: 'viewer' as const,
      accessRequestsTopbar: 'app' as const,
    },
  ])('keeps the sheet below the $name', async (menuProps) => {
    await page.viewport(1440, 900)
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        const url = String(input)
        if (url === '/api/access-requests/count') {
          return Promise.resolve(Response.json({ count: 0 }))
        }
        if (url === '/api/access-requests') {
          return Promise.resolve(
            Response.json({
              received: [],
              sent: [],
              receivedPendingCount: 0,
            }),
          )
        }
        return Promise.resolve(new Response(null))
      }),
    )

    const host = document.createElement('div')
    const onAccessRequestsOpenChange = vi.fn()
    document.body.appendChild(host)
    root = createRoot(host)
    root.render(
      <LocaleProvider locale="ja">
        <TooltipProvider>
          <AppTopbar>
            <button type="button" data-home-header-action>
              Home action
            </button>
            <AvatarMenu
              user={{
                id: 'user-1',
                email: 'user@example.com',
                name: 'User',
                image: null,
                initial: 'U',
              }}
              variant={menuProps.variant}
              accessRequestsTopbar={menuProps.accessRequestsTopbar}
              onAccessRequestsOpenChange={onAccessRequestsOpenChange}
            />
          </AppTopbar>
        </TooltipProvider>
      </LocaleProvider>,
    )

    await page.getByRole('button', { name: 'user@example.com' }).click()
    await page
      .getByRole('menuitem', { name: ja.t('accessRequests.title') })
      .click()

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(receivedEmpty),
    )
    const sheet = await openedSheet()

    const topbar = document.querySelector<HTMLElement>('header')
    expect(sheet.getBoundingClientRect().top).toBe(
      topbar?.getBoundingClientRect().bottom,
    )
    expect(document.querySelector('[data-slot="sheet-overlay"]')).toBeNull()
    expect(onAccessRequestsOpenChange).toHaveBeenCalledExactlyOnceWith(true)
    const headerAction = document.querySelector<HTMLButtonElement>(
      '[data-home-header-action]',
    )!
    const headerClick = vi.fn()
    headerAction.addEventListener('click', headerClick)
    headerAction.click()
    expect(headerClick).toHaveBeenCalledOnce()
    expect(sheet.contains(document.activeElement)).toBe(true)
    expect(document.body.textContent).toContain(receivedEmpty)
  })

  test.each([
    { viewport: 'desktop', width: 1440, height: 900 },
    { viewport: 'mobile', width: 390, height: 844 },
  ])(
    'keeps the sheet open from the actual Viewer chrome on $viewport',
    async ({ width, height }) => {
      await page.viewport(width, height)
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL) => {
          const url = String(input)
          if (url === '/api/access-requests/count') {
            return Promise.resolve(Response.json({ count: 0 }))
          }
          if (url === '/api/access-requests') {
            return Promise.resolve(
              Response.json({
                received: [],
                sent: [],
                receivedPendingCount: 0,
              }),
            )
          }
          return Promise.resolve(new Response(null))
        }),
      )

      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      const router = createMemoryRouter(
        [
          {
            path: '*',
            element: (
              <TooltipProvider>
                <ViewerFixture tooltipOpen />
              </TooltipProvider>
            ),
          },
        ],
        { initialEntries: ['/a/fixture-viewer'] },
      )
      root.render(
        <LocaleProvider locale="ja">
          <RouterProvider router={router} />
        </LocaleProvider>,
      )

      await expect
        .element(page.getByRole('button', { name: 'viewer@example.test' }))
        .toBeVisible()
      expect(host.querySelector('time')).toBeNull()
      expect(host.textContent).not.toContain('データ更新')
      await page.getByRole('button', { name: 'viewer@example.test' }).click()
      await page
        .getByRole('menuitem', { name: ja.t('accessRequests.title') })
        .click()

      await vi.waitFor(() =>
        expect(document.body.textContent).toContain(receivedEmpty),
      )
      const sheet = await openedSheet()

      if (width > 820) {
        const topbar = document.querySelector('#viewer-topbar')
        const rect = sheet.getBoundingClientRect()
        expect(rect.top).toBe(topbar?.getBoundingClientRect().bottom)
        // The sheet slides in from the right, so it only sits flush against
        // that edge once the animation has run; mid-slide it is still off
        // screen. The top edge never moves, so it alone cannot see this.
        expect(rect.right).toBe(document.documentElement.clientWidth)
      }
      expect(document.querySelector('[data-slot="sheet-overlay"]')).toBeNull()
      expect(sheet.contains(document.activeElement)).toBe(true)
      expect(document.body.textContent).toContain(receivedEmpty)
    },
  )

  test.each([
    { viewport: 'desktop', width: 1440, height: 900 },
    { viewport: 'mobile', width: 390, height: 844 },
  ])(
    'opens a linked request over the actual Viewer on $viewport',
    async ({ width, height }) => {
      await page.viewport(width, height)
      vi.stubGlobal(
        'fetch',
        vi.fn((input: RequestInfo | URL) => {
          const url = String(input)
          if (url === '/api/access-requests?request=request-1') {
            return Promise.resolve(
              Response.json({
                received: [
                  {
                    id: 'request-1',
                    requesterName: 'Requester',
                    requesterEmail: 'requester@example.com',
                    shareableId: 'fixture-viewer',
                    shareableTitle: 'Review notes',
                    projectId: 'fixture-project',
                    projectName: 'Fixture project',
                    canGrantArtifact: true,
                    canGrantProject: true,
                    createdAt: '2026-09-01T00:00:00.000Z',
                  },
                ],
                sent: [],
                receivedPendingCount: 1,
              }),
            )
          }
          return Promise.resolve(new Response(null))
        }),
      )

      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      const router = createMemoryRouter(
        [
          {
            path: '*',
            element: (
              <TooltipProvider>
                <ViewerFixture tooltipOpen />
              </TooltipProvider>
            ),
          },
        ],
        {
          initialEntries: ['/a/fixture-viewer?access-request=request-1'],
        },
      )
      root.render(
        <LocaleProvider locale="ja">
          <RouterProvider router={router} />
        </LocaleProvider>,
      )

      await vi.waitFor(() =>
        expect(document.body.textContent).toContain(
          'Requester (requester@example.com)',
        ),
      )

      expect(
        document.querySelector('[data-slot="sheet-content"]'),
      ).not.toBeNull()
      expect(document.body.textContent).toContain('Review notes')
      expect(document.querySelector('iframe')).not.toBeNull()

      await page.getByRole('button', { name: '閉じる' }).click()
      expect(navigateMock).toHaveBeenCalledWith(
        { pathname: '/a/fixture-viewer', search: '', hash: '' },
        { replace: true },
      )
    },
  )

  test('shows a safe state when a linked request is no longer reviewable', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn((input: RequestInfo | URL) => {
        if (String(input) === '/api/access-requests?request=processed') {
          return Promise.resolve(
            Response.json({
              received: [],
              sent: [],
              receivedPendingCount: 0,
            }),
          )
        }
        return Promise.resolve(new Response(null))
      }),
    )

    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    const router = createMemoryRouter(
      [
        {
          path: '*',
          element: (
            <TooltipProvider>
              <ViewerFixture tooltipOpen />
            </TooltipProvider>
          ),
        },
      ],
      { initialEntries: ['/a/fixture-viewer?access-request=processed'] },
    )
    root.render(
      <LocaleProvider locale="ja">
        <RouterProvider router={router} />
      </LocaleProvider>,
    )

    await vi.waitFor(() =>
      expect(document.body.textContent).toContain(
        ja.t('accessRequests.unavailableError'),
      ),
    )

    expect(document.querySelector('iframe')).not.toBeNull()
    expect(document.body.textContent).not.toContain(receivedEmpty)
  })
})
