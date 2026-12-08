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

async function renderPricing(locale: 'en' | 'ja') {
  document.documentElement.lang = locale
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
  return host
}

function visibleRows(host: HTMLElement) {
  return [...host.querySelectorAll('tbody tr')].filter(
    (row) => getComputedStyle(row).display !== 'none',
  )
}

describe('pricing page on a phone', () => {
  test.each(['en', 'ja'] as const)(
    'fits the %s page and every plan column in a 390px viewport',
    async (locale) => {
      await page.viewport(390, 844)
      const host = await renderPricing(locale)
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(
        window.innerWidth,
      )
      const table = host.querySelector('[data-slot="table-container"]')!
      expect(table.scrollWidth).toBeLessThanOrEqual(table.clientWidth)
    },
  )

  test.each([
    ['en', 'Compare all', 'Show differences only'],
    ['ja', 'すべて比較', '違いだけ表示'],
  ] as const)(
    'shows only the rows that differ in %s until the visitor asks for all of them',
    async (locale, compareAll, differencesOnly) => {
      await page.viewport(390, 844)
      const host = await renderPricing(locale)
      const allRows = host.querySelectorAll('tbody tr').length
      const sameRows = host.querySelectorAll(
        'tbody tr[data-same-in-every-plan]',
      ).length
      expect(sameRows).toBeGreaterThan(0)
      expect(visibleRows(host)).toHaveLength(allRows - sameRows)
      for (const row of visibleRows(host)) {
        expect(row.hasAttribute('data-same-in-every-plan')).toBe(false)
      }

      await page.getByRole('button', { name: compareAll }).click()
      await vi.waitFor(() => expect(visibleRows(host)).toHaveLength(allRows))
      await expect
        .element(page.getByRole('button', { name: differencesOnly }))
        .toHaveAttribute('aria-expanded', 'true')
    },
  )

  test('keeps every row on a wide screen without the toggle', async () => {
    await page.viewport(1280, 800)
    const host = await renderPricing('en')
    expect(visibleRows(host)).toHaveLength(
      host.querySelectorAll('tbody tr').length,
    )
    const toggle = [...host.querySelectorAll('button')].find(
      (button) => button.textContent === 'Compare all',
    )
    expect(toggle && getComputedStyle(toggle).display).toBe('none')
  })
})
