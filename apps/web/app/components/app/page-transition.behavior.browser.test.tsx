import { act } from 'react'
import { createRoot } from 'react-dom/client'
import {
  createMemoryRouter,
  Link,
  Outlet,
  RouterProvider,
  useLocation,
  useNavigation,
} from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { PreviousPathProvider, useReturnFocus } from '~/hooks/use-return-focus'
import '../../../../../packages/ui/src/styles/tokens.css'
import '~/styles/view-transitions.css'
import { ArtifactLink } from './artifact-link'
import {
  ArtifactRowSurface,
  ArtifactSurface,
  FramedOutlet,
  PageTransition,
  type PageFrameHandle,
} from './page-transition'

const loadList = () =>
  new Promise((resolve) => queueMicrotask(() => resolve(null)))

// The pending navigation names the row that grows into the document, so the
// file arrives after the list has rendered it.
const loadFile = () =>
  vi.waitFor(() => {
    if (!document.querySelector('[aria-busy="true"]'))
      throw new Error('the list has not rendered the pending navigation')
    return null
  })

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
  const pending = useNavigation().state !== 'idle'
  return (
    <main key={search} aria-busy={pending}>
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
        <p data-sandbox-state="ready">file</p>
      </ArtifactSurface>
    </main>
  )
}

afterEach(() => {
  vi.restoreAllMocks()
  document.body.replaceChildren()
})

async function surfaceDuration(transition: ViewTransition | undefined) {
  await transition?.ready
  return getComputedStyle(
    document.documentElement,
    '::view-transition-group(artifact-a1-surface)',
  ).animationDuration
}

test('moving between pages animates and returns focus, filtering a list does not', async () => {
  const start = vi.spyOn(document, 'startViewTransition')
  const router = createMemoryRouter(
    [
      {
        element: <Layout />,
        children: [
          { path: '/meetings', element: <List />, loader: loadList },
          { path: '/a/:id', element: <File />, loader: loadFile },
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
  expect(await surfaceDuration(start.mock.results[0]?.value)).toBe('0.3s')

  back.click()
  const row = await link('open')
  await vi.waitFor(() => expect(document.activeElement).toBe(row))
  expect(start).toHaveBeenCalledTimes(2)
  expect(await surfaceDuration(start.mock.results[1]?.value)).toBe('0.2s')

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

test('pages from different route trees keep one frame, drawn above the moving page', async () => {
  const start = vi.spyOn(document, 'startViewTransition')
  const handle: PageFrameHandle = {
    pageFrame: (_, page) => (
      <>
        <div data-left-nav>{page}</div>
        <nav data-bottom-tab-bar style={{ viewTransitionName: 'app-tab-bar' }}>
          <Link to="/">home</Link>
          <Link to="/files">files</Link>
        </nav>
      </>
    ),
  }
  const loader = () => ({ signedIn: true })
  const router = createMemoryRouter(
    [
      {
        element: <FramedOutlet />,
        children: [
          {
            id: 'home',
            handle,
            loader,
            children: [{ path: '/', element: <main>Home page</main> }],
          },
          {
            id: 'lists',
            handle,
            loader,
            children: [{ path: '/files', element: <main>Files page</main> }],
          },
        ],
      },
    ],
    { initialEntries: ['/'] },
  )
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  root.render(<RouterProvider router={router} />)
  const bar = await vi.waitFor(() => {
    const found = container.querySelector('[data-bottom-tab-bar]')
    if (!found) throw new Error('no bar')
    return found
  })
  const files = bar.querySelector<HTMLAnchorElement>('a[href="/files"]')
  if (!files) throw new Error('no link to files')
  files.focus()
  files.click()
  await vi.waitFor(() =>
    expect(container.querySelector('main')?.textContent).toBe('Files page'),
  )
  expect(container.querySelector('[data-bottom-tab-bar]')).toBe(bar)
  expect(document.activeElement).toBe(files)
  expect(start).toHaveBeenCalledTimes(1)
  const transition: ViewTransition | undefined = start.mock.results[0]?.value
  await transition?.ready
  const style = (pseudo: string) =>
    getComputedStyle(document.documentElement, pseudo)
  expect(style('::view-transition-old(root)').display).toBe('none')
  expect(
    Number(style('::view-transition-group(app-tab-bar)').zIndex),
  ).toBeGreaterThan(0)
  expect(style('::view-transition-old(app-tab-bar)').display).toBe('none')
  await act(async () => root.unmount())
})
