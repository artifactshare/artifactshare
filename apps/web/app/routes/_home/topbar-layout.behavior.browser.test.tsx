import { afterEach, describe, expect, test, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { createRoutesStub } from 'react-router'
import { page } from 'vitest/browser'
import { Topbar } from './+components/topbar'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import { waitForBrowserLayout } from '~/test/browser-layout'
import '~/app.css'

const user = {
  id: 'u1',
  email: 'u1@example.com',
  name: 'User',
  image: null,
  initial: 'U',
}

const Stub = createRoutesStub([
  {
    path: '*',
    Component: () => (
      <TooltipProvider>
        <Topbar
          workspaceName="A workspace with a rather long name for the top bar"
          user={user}
          joinedProjects={[{ id: 'p1', name: 'P1', newCount: 0 }]}
          skills
        />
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

async function mount(width: number) {
  await page.viewport(width, 600)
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
      if (x > 1 && y > 1)
        pairs.push(
          `${a.getAttribute('aria-label')} × ${b.getAttribute('aria-label')}`,
        )
    }
  }
  return pairs
}

function navItem(header: HTMLElement, name: string) {
  const item = header.querySelector(`nav [aria-label="${name}"]`)!
  return {
    icon: shown(item.querySelector('svg')!),
    label: shown(item.querySelector('span')!),
  }
}

describe('Topbar layout across widths', () => {
  test.each([600, 700, 860, 979, 980, 1100, 1279, 1280, 1440])(
    'no top bar controls overlap or leave the viewport at %ipx',
    async (width) => {
      const header = await mount(width)
      expect(overlaps(header)).toEqual([])
      expect(header.scrollWidth).toBeLessThanOrEqual(header.clientWidth)
    },
  )

  test.each([
    [700, { icon: true, label: false }],
    [1024, { icon: false, label: true }],
    [1440, { icon: true, label: true }],
  ])('nav items at %ipx show %o', async (width, expected) => {
    const header = await mount(width)
    for (const name of ['Home', 'Projects', 'Skills'])
      expect(navItem(header, name)).toEqual(expected)
  })
})
