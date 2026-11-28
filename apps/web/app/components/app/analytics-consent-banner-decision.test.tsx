// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { expect, test, vi } from 'vitest'

vi.mock('~/hooks/use-t', () => ({
  useT: () => ({ t: (key: string) => key, locale: 'en' }),
}))

import { AnalyticsConsentBanner } from './analytics-consent-banner'
import {
  AnalyticsConsentProvider,
  useAnalyticsConsent,
} from './analytics-consent-provider'

function Opener() {
  const { openBanner } = useAnalyticsConsent()
  return (
    <button
      type="button"
      data-testid="opener"
      onClick={(event) => openBanner(event.currentTarget)}
    >
      Analytics settings
    </button>
  )
}

test('a decision closes the banner and returns focus once the submission settles', async () => {
  let finishDecision!: () => void
  const action = vi.fn(
    () =>
      new Promise<{ ok: true }>((resolve) => {
        finishDecision = () => resolve({ ok: true })
      }),
  )
  const router = createMemoryRouter(
    [
      {
        id: 'root',
        path: '/',
        loader: () => ({ analyticsConsent: { showBanner: false } }),
        element: (
          <AnalyticsConsentProvider>
            <Opener />
            <AnalyticsConsentBanner />
            <Outlet />
          </AnalyticsConsentProvider>
        ),
        children: [{ path: 'set-analytics-consent', action }],
      },
    ],
    { initialEntries: ['/'] },
  )
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const opener = () =>
    container.querySelector<HTMLButtonElement>('[data-testid="opener"]')!
  const banner = () =>
    container.querySelector('[data-analytics-consent-banner]')
  const button = (label: string) =>
    [...container.querySelectorAll<HTMLButtonElement>('button')].find(
      (candidate) => candidate.textContent === label,
    )!
  try {
    await act(async () => root.render(<RouterProvider router={router} />))
    await vi.waitFor(() => expect(opener()).not.toBeNull())
    await act(async () => opener().click())
    expect(banner()).not.toBeNull()

    await act(async () => button('analyticsConsent.banner.decline').click())
    await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(1))
    expect(banner()).not.toBeNull()
    expect(button('analyticsConsent.banner.accept').disabled).toBe(true)

    await act(async () => finishDecision())
    await vi.waitFor(() => expect(banner()).toBeNull())
    expect(document.activeElement).toBe(opener())
  } finally {
    await act(async () => root.unmount())
    router.dispose()
    container.remove()
  }
})
