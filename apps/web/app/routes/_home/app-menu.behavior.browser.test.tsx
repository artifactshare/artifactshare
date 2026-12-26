import { afterEach, describe, expect, test } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { createRoutesStub, useLocation } from 'react-router'
import { page, userEvent } from 'vitest/browser'
import { TooltipProvider } from '~/components/ui/tooltip'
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
  leftNav: true,
}

function Page() {
  return <output data-route>{useLocation().pathname}</output>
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
})
