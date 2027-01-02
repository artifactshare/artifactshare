import { afterEach, describe, expect, test, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { createRoutesStub, useLocation, useNavigate } from 'react-router'
import { page, server, userEvent } from 'vitest/browser'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import { AppShell } from '~/routes/_protected/+components/app-shell'
import '~/app.css'

const joinedProjects = [
  { id: 'tokyo', name: '仕様確認用プロジェクトの長い名前東京', newCount: 0 },
  {
    id: 'osaka',
    name: '仕様確認用プロジェクトの長い名前東京',
    newCount: 1,
    workspaceName: 'partner.example',
  },
  { id: 'ascii', name: `ASCIIprojectname_${'x'.repeat(72)}`, newCount: 100 },
]

const data = {
  workspaceName: 'Workspace',
  user: {
    id: 'u1',
    email: 'u1@example.com',
    name: 'User',
    image: null,
    initial: 'U',
  },
  joinedProjects,
  skills: true,
}

function Page() {
  const navigate = useNavigate()
  return (
    <>
      <output data-route>{useLocation().pathname}</output>
      <button type="button" onClick={() => void navigate(-1)}>
        Go back
      </button>
      <button type="button" onClick={() => void navigate(1)}>
        Go forward
      </button>
    </>
  )
}

const Stub = createRoutesStub([
  {
    path: '*',
    Component: () => (
      <TooltipProvider>
        <AppShell data={data}>
          <Page />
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

async function mount(width: number) {
  await page.viewport(width, 800)
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(<Stub initialEntries={['/']} />)
  await expect.element(page.getByText('/', { exact: true })).toBeVisible()
}

const dialog = () => page.getByRole('dialog', { name: 'Workspace' })
const menuButton = () => page.getByRole('button', { name: 'Menu' })

describe('App menu', () => {
  test('a followed project shows its workspace and new count, and opens in one click', async () => {
    await mount(1280)
    const projects = page.getByRole('list', { name: 'Followed projects' })
    await expect
      .element(
        projects.getByRole('link', {
          name: '仕様確認用プロジェクトの長い名前東京 partner.example 1 new',
        }),
      )
      .toBeVisible()
    await expect.element(projects.getByText('99+ new')).toBeVisible()

    await projects.getByText('partner.example').click()
    await expect.element(page.getByText('/projects/osaka')).toBeVisible()
    const current = document.querySelectorAll(
      '#app-topbar nav [aria-current="page"]',
    )
    expect([...current].map((link) => link.getAttribute('href'))).toEqual([
      '/projects/osaka',
    ])
  })

  test.each([390, 768])(
    'at %ipx the menu opens from Menu and returns focus on Escape',
    async (width) => {
      await mount(width)
      await menuButton().click()
      await expect.element(dialog()).toBeVisible()
      await userEvent.keyboard('{Escape}')
      await expect.element(dialog()).not.toBeInTheDocument()
      await expect.element(menuButton()).toHaveFocus()
    },
  )

  test.each([390, 768])(
    'at %ipx following a link in the menu closes it',
    async (width) => {
      await mount(width)
      await menuButton().click()
      await dialog().getByRole('link', { name: 'Recently seen' }).click()
      await expect.element(page.getByText('/recent')).toBeVisible()
      await expect.element(dialog()).not.toBeInTheDocument()
    },
  )

  test('widening to the left column closes the open menu', async () => {
    await mount(768)
    await menuButton().click()
    await expect.element(dialog()).toBeVisible()
    await page.viewport(1280, 800)
    await vi.waitFor(() =>
      expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull(),
    )
    await page.viewport(768, 800)
    await expect.element(menuButton()).toBeVisible()
    await expect.element(dialog()).not.toBeInTheDocument()
  })

  test('a closing menu covers the page until it is gone', async () => {
    await mount(768)
    const { x, y, width, height } = menuButton()
      .element()
      .getBoundingClientRect()
    await menuButton().click()
    await expect.element(dialog()).toBeVisible()
    const reachable = () =>
      document
        .elementFromPoint(x + width / 2, y + height / 2)
        ?.closest('button')?.textContent === 'Menu'
    const sheet = () => document.querySelector('[data-slot="sheet-content"]')
    await dialog().getByRole('link', { name: 'My files' }).click()
    let closingFrames = 0
    let reachableFrames = 0
    while (sheet()) {
      closingFrames++
      if (reachable()) reachableFrames++
      await new Promise(requestAnimationFrame)
    }
    expect(closingFrames).toBeGreaterThan(0)
    expect(reachableFrames).toBe(0)
    expect(reachable()).toBe(true)
  })

  test('the menu opens and closes without motion when reduced motion is on', async () => {
    const moving = () =>
      document
        .getAnimations()
        .filter((animation) => animation.playState === 'running').length
    await server.commands.setReducedMotion('no-preference')
    try {
      await mount(768)
      await menuButton().click()
      await vi.waitFor(() => expect(moving()).toBeGreaterThan(0))
      await userEvent.keyboard('{Escape}')
      await expect.element(dialog()).not.toBeInTheDocument()
      await vi.waitFor(() => expect(moving()).toBe(0))

      await server.commands.setReducedMotion('reduce')
      await menuButton().click()
      await expect.element(dialog()).toBeVisible()
      expect(moving()).toBe(0)
      await dialog().getByRole('link', { name: 'My files' }).click()
      await expect.element(page.getByText('/files')).toBeVisible()
      expect(document.querySelector('[data-slot="sheet-content"]')).toBeNull()
      expect(moving()).toBe(0)
    } finally {
      await server.commands.setReducedMotion(null)
    }
  })

  test('the menu stays closed after Back and Forward', async () => {
    await mount(768)
    await menuButton().click()
    await dialog().getByRole('link', { name: 'My files' }).click()
    await expect.element(page.getByText('/files')).toBeVisible()
    await menuButton().click()
    await expect.element(dialog()).toBeVisible()
    page
      .getByRole('button', { name: 'Go back', includeHidden: true })
      .element()
      .dispatchEvent(new MouseEvent('click', { bubbles: true }))
    await expect.element(page.getByText('/', { exact: true })).toBeVisible()
    await expect.element(dialog()).not.toBeInTheDocument()
    await page.getByRole('button', { name: 'Go forward' }).click()
    await expect.element(page.getByText('/files')).toBeVisible()
    await expect.element(dialog()).not.toBeInTheDocument()
  })

  test('search opens over the page, wider than the column', async () => {
    await mount(1280)
    await userEvent.keyboard('{Control>}k{/Control}')
    const field = page.getByRole('combobox')
    await expect.element(field).toHaveFocus()
    const box = document
      .querySelector('[data-search-field]')!
      .getBoundingClientRect()
    expect(box.left).toBeLessThan(240)
    expect(box.right).toBeGreaterThan(500)
    await userEvent.keyboard('{Escape}')
    await expect
      .element(page.getByRole('button', { name: /^Search/ }))
      .toHaveFocus()
  })

  test('the phone menu keeps settings in view', async () => {
    await mount(390)
    await page.viewport(390, 480)
    await menuButton().click()
    await expect
      .element(dialog().getByRole('link', { name: 'Settings' }))
      .toBeInViewport()
  })

  test('the first Tab stop skips the menu', async () => {
    await mount(1280)
    await userEvent.keyboard('{Tab}')
    await userEvent.keyboard('{Enter}')
    expect(document.activeElement?.id).toBe('app-content')
  })

  test('a tapped tab is selected before its page arrives', async () => {
    await page.viewport(390, 800)
    let arrive = () => {}
    const arrived = new Promise<null>((resolve) => {
      arrive = () => resolve(null)
    })
    const element = (
      <TooltipProvider>
        <AppShell data={data}>
          <Page />
        </AppShell>
      </TooltipProvider>
    )
    const Slow = createRoutesStub([
      { path: '/', Component: () => element },
      { path: '/files', Component: () => element, loader: () => arrived },
    ])
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    root.render(<Slow initialEntries={['/']} />)
    const tab = (name: string) =>
      page.getByRole('navigation', { name: 'Menu' }).getByRole('link', { name })
    await tab('My files').click()
    await expect.element(tab('My files')).toHaveAttribute('data-current')
    await expect.element(tab('Home')).not.toHaveAttribute('data-current')
    await expect.element(tab('Home')).toHaveAttribute('aria-current', 'page')
    const loading = () => document.querySelector('[data-tab-loading]')
    const loadingShown = () =>
      loading()?.checkVisibility({ visibilityProperty: true })
    expect(loadingShown()).toBe(false)
    await vi.waitFor(() => expect(loadingShown()).toBe(true))
    expect(loading()?.textContent).toContain('My files')
    arrive()
    await expect
      .element(tab('My files'))
      .toHaveAttribute('aria-current', 'page')
    expect(loading()).toBeNull()
  })
})
