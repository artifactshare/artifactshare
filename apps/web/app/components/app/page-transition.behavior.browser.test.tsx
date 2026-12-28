import { act } from 'react'
import { createRoot } from 'react-dom/client'
import {
  createMemoryRouter,
  Link,
  Outlet,
  RouterProvider,
  useLocation,
} from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { PreviousPathProvider, useReturnFocus } from '~/hooks/use-return-focus'
import { ArtifactLink } from './artifact-link'
import {
  ArtifactRowSurface,
  ArtifactSurface,
  PageTransition,
} from './page-transition'

const loader = () =>
  new Promise((resolve) => queueMicrotask(() => resolve(null)))

function Layout() {
  const { pathname } = useLocation()
  return (
    <PreviousPathProvider>
      <PageTransition page={pathname}>
        <Outlet />
      </PageTransition>
    </PreviousPathProvider>
  )
}

function List() {
  const { search } = useLocation()
  return (
    <main key={search}>
      <Link to="?show=mine">filter</Link>
      <Row />
    </main>
  )
}

function Row() {
  const linkRef = useReturnFocus('a1')
  return (
    <ArtifactRowSurface artifactId="a1">
      <p>
        <ArtifactLink ref={linkRef} artifactId="a1">
          open
        </ArtifactLink>
      </p>
    </ArtifactRowSurface>
  )
}

function File() {
  return (
    <main>
      <Link to="/meetings">back</Link>
      <ArtifactSurface artifactId="a1">
        <p>file</p>
      </ArtifactSurface>
    </main>
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

test('moving between pages animates and returns focus, filtering a list does not', async () => {
  const start = vi.spyOn(document, 'startViewTransition')
  const router = createMemoryRouter(
    [
      {
        element: <Layout />,
        children: [
          { path: '/meetings', element: <List />, loader },
          { path: '/a/:id', element: <File />, loader },
        ],
      },
    ],
    { initialEntries: ['/meetings'] },
  )
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  root.render(<RouterProvider router={router} />)
  const link = (name: string) =>
    vi.waitFor(() => {
      const found = [...container.querySelectorAll('a')].find(
        (a) => a.textContent === name,
      )
      if (!found) throw new Error(`no link ${name}`)
      return found
    })

  const filter = await link('filter')
  filter.click()
  await vi.waitFor(() =>
    expect(router.state.location.search).toBe('?show=mine'),
  )
  const open = await link('open')
  expect(start).toHaveBeenCalledTimes(0)

  open.click()
  const back = await link('back')
  expect(start).toHaveBeenCalledTimes(1)

  back.click()
  const row = await link('open')
  await vi.waitFor(() => expect(document.activeElement).toBe(row))
  expect(start).toHaveBeenCalledTimes(2)

  const focused = vi.fn()
  container.addEventListener('focusin', focused)
  for (const search of ['?show=mine', '?show=all']) {
    const shown = await link('open')
    await router.navigate(search)
    await vi.waitFor(() => expect(shown.isConnected).toBe(false))
  }
  await act(async () => root.unmount())
  expect(focused).not.toHaveBeenCalled()
})
