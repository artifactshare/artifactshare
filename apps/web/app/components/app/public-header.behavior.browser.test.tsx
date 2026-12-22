import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import { fits, waitForBrowserLayout } from '~/test/browser-layout'
import { PublicHeader } from './public-header'
import '~/app.css'

let root: Root | undefined
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

async function renderHeader(locale: 'en' | 'ja') {
  document.documentElement.lang = locale
  const host = document.createElement('div')
  document.body.replaceChildren(host)
  const router = createMemoryRouter([{ path: '*', element: <PublicHeader /> }])
  root = createRoot(host)
  root.render(
    <LocaleProvider locale={locale}>
      <RouterProvider router={router} />
    </LocaleProvider>,
  )
  await vi.waitFor(() => expect(host.querySelector('nav')).not.toBeNull())
  await waitForBrowserLayout()
  return host
}

test.each([
  ['en', 390, 'menu'],
  ['ja', 390, 'menu'],
  ['en', 768, 'menu'],
  ['ja', 768, 'menu'],
  ['en', 1023, 'menu'],
  ['ja', 1023, 'menu'],
  ['en', 1024, 'links'],
  ['ja', 1024, 'links'],
] as const)(
  'fits the %s header in a %ipx viewport and navigates by %s',
  async (locale, width, navigation) => {
    await page.viewport(width, 800)
    const host = await renderHeader(locale)

    const start = host.querySelector('a[href$="/start"]')!
    expect(start.getBoundingClientRect().width).toBeGreaterThan(0)
    for (const control of host.querySelectorAll('a[href], button')) {
      const { right } = control.getBoundingClientRect()
      expect(
        fits(right, width),
        `${control.textContent} ends at ${right}`,
      ).toBe(true)
    }

    const menu = host.querySelector('button[aria-haspopup="menu"]')!
    const links = host.querySelector('nav')!
    expect(menu.checkVisibility()).toBe(navigation === 'menu')
    expect(links.checkVisibility()).toBe(navigation === 'links')
  },
)
