// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { hasViewerReturnContext, viewerReturnTo } from '~/lib/viewer-return'
import { ArtifactLink } from './artifact-link'

afterEach(() => {
  document.body.replaceChildren()
})

test.each([
  '/meetings?page=2',
  '/skills/s1',
  '/projects/p1/files',
  '/projects/p1/activity',
  '/search?q=notes',
])('a file opened from %s can return there', async (from) => {
  const router = createMemoryRouter(
    [
      { path: '/a/:id', element: <p>file</p> },
      { path: '*', element: <ArtifactLink artifactId="a1">open</ArtifactLink> },
    ],
    { initialEntries: [from] },
  )
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  await act(async () => root.render(<RouterProvider router={router} />))
  await act(async () => container.querySelector('a')!.click())
  await vi.waitFor(() => expect(router.state.location.pathname).toBe('/a/a1'))
  expect(hasViewerReturnContext(router.state.location.state)).toBe(true)
  expect(viewerReturnTo(router.state.location.state)).toBe(from)
  await act(async () => root.unmount())
})
