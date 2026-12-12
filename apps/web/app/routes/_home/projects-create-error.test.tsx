// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, Outlet, RouterProvider } from 'react-router'
import { expect, test, vi } from 'vitest'
import type { Route } from './_protected/+types/projects'

vi.mock('cloudflare:workers', () => ({ env: {} }))

import ProjectsIndex from './_protected/projects'

const loaderData = {
  rows: [],
  sharedProjects: [],
} as unknown as Route.ComponentProps['loaderData']

const REFUSAL =
  'You do not have permission to create projects in this workspace.'

test('a refusal hides when the dialog closes and shows again on the next submit', async () => {
  const action = vi.fn(() => ({
    intent: 'create-project' as const,
    errorKey: 'project.errorCreateNotAllowed' as const,
  }))
  const router = createMemoryRouter(
    [
      {
        path: '/',
        element: (
          <Outlet context={{ signedIn: true, workspaceName: 'Workspace' }} />
        ),
        children: [
          {
            path: 'projects',
            action,
            element: (
              <ProjectsIndex
                {...({ loaderData } as unknown as Route.ComponentProps)}
              />
            ),
          },
        ],
      },
    ],
    { initialEntries: ['/projects?create=1'] },
  )
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const dialog = () => document.querySelector<HTMLElement>('[role="dialog"]')
  const errorShown = () => dialog()?.textContent?.includes(REFUSAL) ?? false
  const submit = async () => {
    const form = dialog()!.querySelector('form')!
    form.querySelector<HTMLInputElement>('input[name="name"]')!.value = 'Draft'
    await act(async () =>
      form.querySelector<HTMLButtonElement>('button[type="submit"]')!.click(),
    )
  }
  try {
    await act(async () => root.render(<RouterProvider router={router} />))
    await submit()
    await vi.waitFor(() => expect(errorShown()).toBe(true))

    await act(async () => {
      dialog()!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }),
      )
    })
    await vi.waitFor(() => expect(dialog()).toBeNull())

    const createButton = [
      ...container.querySelectorAll<HTMLButtonElement>('button'),
    ].find((button) => button.textContent === 'Create')!
    await act(async () => createButton.click())
    await vi.waitFor(() => expect(dialog()).not.toBeNull())
    expect(errorShown()).toBe(false)

    await submit()
    await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(2))
    await vi.waitFor(() => expect(errorShown()).toBe(true))
  } finally {
    await act(async () => root.unmount())
    router.dispose()
    container.remove()
  }
})
