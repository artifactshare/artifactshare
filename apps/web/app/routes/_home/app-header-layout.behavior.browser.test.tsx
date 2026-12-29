import { afterEach, describe, expect, test, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { createRoutesStub } from 'react-router'
import { page } from 'vitest/browser'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import { AppShell } from '~/routes/_protected/+components/app-shell'
import { waitForBrowserLayout } from '~/test/browser-layout'
import '~/app.css'

const LONG_NAME =
  '株式会社アーティファクトシェア・ホールディングス 東日本営業本部 デジタル推進室 共有ワークスペース'

const data = {
  workspaceName: LONG_NAME,
  user: {
    id: 'u1',
    email: 'u1@example.com',
    name: 'A person with a rather long name for the menu',
    image: null,
    initial: 'U',
  },
  joinedProjects: Array.from({ length: 9 }, (_, index) => ({
    id: `p${index}`,
    name: `Project ${index} with a long name that has to be cut`,
    newCount: index === 0 ? 120 : 0,
  })),
  skills: true,
  leftNav: true,
}

const Stub = createRoutesStub([
  {
    path: '*',
    Component: () => (
      <TooltipProvider>
        <AppShell data={data}>
          <div style={{ height: 3000 }}>Page</div>
        </AppShell>
      </TooltipProvider>
    ),
  },
])

let root: Root | undefined

afterEach(() => {
  root?.unmount()
  root = undefined
  document.body.replaceChildren()
})

async function mount(width: number, height = 800) {
  await page.viewport(width, height)
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(<Stub initialEntries={['/']} />)
  await vi.waitFor(() =>
    expect(document.querySelector('#app-topbar nav')).not.toBeNull(),
  )
  await waitForBrowserLayout()
  return document.querySelector<HTMLElement>('#app-topbar')!
}

function shown(element: Element) {
  const box = element.getBoundingClientRect()
  return box.width > 0 && box.height > 0
}

function overlaps(header: HTMLElement) {
  const controls = [...header.querySelectorAll('a, button')].filter(shown)
  const pairs: string[] = []
  for (const [index, a] of controls.entries()) {
    for (const b of controls.slice(index + 1)) {
      const p = a.getBoundingClientRect()
      const q = b.getBoundingClientRect()
      const x = Math.min(p.right, q.right) - Math.max(p.left, q.left)
      const y = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top)
      if (x > 1 && y > 1) pairs.push(`${a.textContent} × ${b.textContent}`)
    }
  }
  return pairs
}

describe('AppHeader layout across widths', () => {
  test.each([320, 390, 599, 600, 768, 1023, 1024, 1440])(
    'no controls overlap or leave the viewport at %ipx',
    async (width) => {
      const header = await mount(width)
      expect(overlaps(header)).toEqual([])
      expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth)
      expect(document.documentElement.scrollWidth).toBeLessThanOrEqual(width)
    },
  )

  test.each([600, 768, 1023])(
    'a long workspace name leaves room to read the search box at %ipx',
    async (width) => {
      const header = await mount(width)
      const search = header.querySelector('[data-search-trigger]')!
      expect(search.getBoundingClientRect().width).toBeGreaterThanOrEqual(160)
    },
  )

  test.each([
    [390, { column: false, menuInBar: false, tabs: true }],
    [768, { column: false, menuInBar: true, tabs: false }],
    [1024, { column: true, menuInBar: false, tabs: false }],
  ])('%ipx has one way to the menu: %o', async (width, expected) => {
    const header = await mount(width)
    const button = [...header.querySelectorAll('button')].find(
      (element) => element.textContent === 'Menu',
    )!
    expect({
      column: shown(header.querySelector('nav')!),
      menuInBar: shown(button),
      tabs: shown(document.querySelector('[data-bottom-tab-bar]')!),
    }).toEqual(expected)
  })

  test('the column stays beside the page while it scrolls', async () => {
    const header = await mount(1280)
    const content = document.querySelector('#app-content')!
    expect(header.getBoundingClientRect().right).toBeLessThanOrEqual(
      content.getBoundingClientRect().left,
    )
    window.scrollTo(0, 1200)
    await waitForBrowserLayout()
    expect(header.getBoundingClientRect().top).toBe(0)
    expect(header.getBoundingClientRect().bottom).toBe(800)
  })

  test('settings and the account stay on screen in a short window', async () => {
    const header = await mount(1280, 460)
    const settings = header.querySelector('a[href="/settings/tokens"]')!
    const account = header.querySelector('[data-avatar-menu-trigger]')!
    for (const element of [settings, account])
      expect(element.getBoundingClientRect().bottom).toBeLessThanOrEqual(460)
  })
})
