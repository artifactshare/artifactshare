import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, describe, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import { TooltipProvider } from '~/components/ui/tooltip'
import { waitForBrowserLayout } from '~/test/browser-layout'
import { PricingPage } from './pricing-page'
import '~/app.css'

let root: Root | undefined
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

describe('pricing page on a phone', () => {
  test.each(['en', 'ja'] as const)(
    'fits the %s page and every plan column in a 390px viewport',
    async (locale) => {
      document.documentElement.lang = locale
      await page.viewport(390, 844)
      const host = document.createElement('div')
      document.body.replaceChildren(host)
      const router = createMemoryRouter(
        [
          {
            path: '/pricing',
            element: (
              <TooltipProvider>
                <PricingPage
                  locale={locale}
                  initialCurrency="jpy"
                  signedIn={false}
                />
              </TooltipProvider>
            ),
          },
        ],
        { initialEntries: ['/pricing'] },
      )
      root = createRoot(host)
      root.render(
        <LocaleProvider locale={locale}>
          <RouterProvider router={router} />
        </LocaleProvider>,
      )
      await vi.waitFor(() => expect(host.querySelector('table')).not.toBeNull())
      await waitForBrowserLayout()
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
        window.innerWidth,
      )
      const table = host.querySelector('[data-slot="table-container"]')!
      expect(table.scrollWidth).toBeLessThanOrEqual(table.clientWidth)
    },
  )
})
