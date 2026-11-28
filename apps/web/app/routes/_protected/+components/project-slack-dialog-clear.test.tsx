// @vitest-environment happy-dom
import { act, useState } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { expect, test, vi } from 'vitest'

vi.mock('~/hooks/use-t', () => ({
  useT: () => ({
    t: (key: string) => key,
    tPlural: (key: string) => key,
    locale: 'en',
  }),
}))

import { ProjectSlackDialog } from './project-slack-dialog'

function Host() {
  const [open, setOpen] = useState(true)
  return (
    <>
      <output data-testid="open">{String(open)}</output>
      <ProjectSlackDialog open={open} onOpenChange={setOpen} projectId="p1" />
    </>
  )
}

test('clearing the channel keeps the dialog open and closable only by the clear until it finishes', async () => {
  let finishClear!: () => void
  const action = vi.fn(
    () =>
      new Promise<{ intent: string; ok: true }>((resolve) => {
        finishClear = () => resolve({ intent: 'clear-slack-channel', ok: true })
      }),
  )
  const router = createMemoryRouter(
    [
      { path: '/projects/:id', element: <Host /> },
      {
        path: '/projects/:id/slack',
        loader: () => ({
          current: {
            channelName: 'general',
            teamName: 'Workspace',
            updatedBy: 'User',
            updatedAt: '2026-07-29T00:00:00Z',
            requiresReauthorization: false,
          },
        }),
        action,
      },
    ],
    { initialEntries: ['/projects/p1'] },
  )
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  const open = () =>
    container.querySelector('[data-testid="open"]')?.textContent
  const clearButton = () =>
    [...document.querySelectorAll<HTMLButtonElement>('button')].find(
      (button) => button.textContent === 'project.slack.clear',
    )
  try {
    await act(async () => root.render(<RouterProvider router={router} />))
    await vi.waitFor(() => expect(clearButton()).toBeDefined())

    await act(async () => clearButton()!.click())
    await vi.waitFor(() => expect(action).toHaveBeenCalledTimes(1))
    expect(open()).toBe('true')
    const closeButton = [
      ...document.querySelectorAll<HTMLButtonElement>('button'),
    ].find((button) => button.textContent === 'project.slack.close')!
    expect(closeButton.disabled).toBe(true)
    await act(async () => closeButton.click())
    expect(open()).toBe('true')

    await act(async () => finishClear())
    await vi.waitFor(() => expect(open()).toBe('false'))
  } finally {
    await act(async () => root.unmount())
    router.dispose()
    container.remove()
  }
})
