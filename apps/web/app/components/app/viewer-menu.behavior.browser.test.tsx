import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { page, userEvent } from 'vitest/browser'
import { AppTopbar } from './app-topbar'
import { ViewerNav } from './viewer-nav'
import '~/app.css'

let root: Root | undefined
let respond: () => Response

beforeEach(() => {
  respond = () =>
    Response.json({
      joinedProjects: [{ id: 'p1', name: 'Launch', newCount: 0 }],
      skills: true,
      meetings: false,
    })
  vi.spyOn(window, 'fetch').mockImplementation(async () => respond())
})

afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
  vi.restoreAllMocks()
})

async function render({ leftNav = true, anonymous = false } = {}) {
  await page.viewport(1200, 800)
  const router = createMemoryRouter(
    [
      {
        id: 'root',
        path: '*',
        loader: () => ({ leftNav }),
        element: (
          <div>
            <AppTopbar>
              <ViewerNav anonymous={anonymous} />
            </AppTopbar>
            <iframe
              title="File"
              srcDoc="<p>Shared file</p>"
              style={{ width: '100%', height: 600 }}
            />
          </div>
        ),
      },
    ],
    { initialEntries: ['/a/demo'] },
  )
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(<RouterProvider router={router} />)
  await expect.element(logo()).toBeVisible()
  return router
}

const logo = () => page.getByRole('link', { name: 'Artifact Share home' })
const trigger = () => page.getByRole('button', { name: 'Menu' })
const menu = () => page.getByRole('dialog', { name: 'Menu' })
const file = () => page.getByTitle('File')

test.each([
  ['the flag is off', { leftNav: false }],
  ['the visitor is signed out', { anonymous: true }],
])('the logo stays a plain link home when %s', async (_, options) => {
  await render(options)
  await expect.element(trigger()).not.toBeInTheDocument()
  await userEvent.hover(logo())
  expect(window.fetch).not.toHaveBeenCalled()
})

test('hovering the logo opens the menu, and moving to the file closes it', async () => {
  await render()
  await userEvent.hover(logo())
  await expect
    .element(menu().getByRole('link', { name: 'Launch' }))
    .toHaveAttribute('href', '/projects/p1')
  await expect
    .element(menu().getByRole('button', { name: 'Search' }))
    .toBeVisible()
  await userEvent.hover(menu().getByRole('link', { name: 'Settings' }))
  await expect.element(menu()).toBeVisible()
  await userEvent.hover(file())
  await expect.element(menu()).not.toBeInTheDocument()
})

test('a click keeps the menu open until the file is clicked', async () => {
  await render()
  await userEvent.hover(logo())
  await expect.element(menu()).toBeVisible()
  await userEvent.click(trigger())
  const backdrop = await vi.waitFor(() => {
    const element = document.querySelector('[data-viewer-menu-backdrop]')
    expect(element).not.toBeNull()
    return element!
  })
  await expect.element(menu()).toBeVisible()
  await userEvent.click(backdrop, { position: { x: 900, y: 500 } })
  await expect.element(menu()).not.toBeInTheDocument()
})

test('a second click on the button closes the menu', async () => {
  await render()
  await userEvent.click(trigger())
  await expect.element(menu()).toBeVisible()
  await userEvent.click(trigger())
  await expect.element(menu()).not.toBeInTheDocument()
  await expect.element(trigger()).toHaveAttribute('aria-expanded', 'false')
})

test('the keyboard opens the menu, and Escape returns to the button', async () => {
  await render()
  ;(trigger().element() as HTMLElement).focus()
  await userEvent.keyboard('{Enter}')
  await expect.element(menu()).toBeVisible()
  await userEvent.keyboard('{Escape}')
  await expect.element(menu()).not.toBeInTheDocument()
  await expect.element(trigger()).toHaveFocus()
})

test('Search opens a search box over the file, and a query leads to results', async () => {
  const router = await render()
  await userEvent.hover(logo())
  await expect
    .element(menu().getByRole('link', { name: 'Launch' }))
    .toBeVisible()
  respond = () =>
    Response.json({
      files: [],
      recent: [],
      owners: [],
      projects: [],
      searches: [],
    })
  await userEvent.click(menu().getByRole('button', { name: 'Search' }))
  const input = page.getByRole('combobox')
  await expect.element(input).toHaveFocus()
  await expect.element(menu()).not.toBeInTheDocument()
  expect(router.state.location.pathname).toBe('/a/demo')
  await userEvent.keyboard('{Escape}')
  await expect.element(input).not.toBeInTheDocument()
  await expect.element(trigger()).toHaveFocus()

  await userEvent.keyboard('{Enter}')
  await userEvent.click(menu().getByRole('button', { name: 'Search' }))
  await userEvent.fill(input, 'budget')
  await userEvent.keyboard('{Enter}')
  await vi.waitFor(() => expect(router.state.location.pathname).toBe('/search'))
  expect(router.state.location.search).toContain('q=budget')
})

test('clicking the logo still goes home', async () => {
  Object.defineProperty(document, 'startViewTransition', {
    value: undefined,
    configurable: true,
  })
  try {
    const router = await render()
    await userEvent.click(logo())
    await vi.waitFor(() => expect(router.state.location.pathname).toBe('/'))
  } finally {
    Reflect.deleteProperty(document, 'startViewTransition')
  }
})

test('a failed read keeps the fixed pages and can be retried', async () => {
  const succeed = respond
  respond = () => new Response(null, { status: 500 })
  await render()
  await userEvent.click(trigger())
  await expect
    .element(menu().getByRole('link', { name: 'My files' }))
    .toBeVisible()
  respond = succeed
  await userEvent.click(menu().getByRole('alert').getByRole('button'))
  await expect
    .element(menu().getByRole('link', { name: 'Launch' }))
    .toBeVisible()
  await expect.element(menu().getByRole('alert')).not.toBeInTheDocument()
})
