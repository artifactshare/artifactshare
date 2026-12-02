// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { ProjectAudienceDialog } from './project-audience-dialog'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

afterEach(() => {
  vi.unstubAllGlobals()
  document.body.replaceChildren()
})

function buttonNamed(name: string) {
  return [...document.querySelectorAll<HTMLButtonElement>('button')].find(
    (button) => button.textContent === name,
  )
}

test('an editor adds a member with the role picker set to Can post', async () => {
  const saves: unknown[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null
      if (!String(input).endsWith('/share-defaults'))
        return Response.json({ candidates: [] })
      if (body?.action === 'lookup') return Response.json({ entries: [] })
      saves.push(body)
      return Response.json({ ok: true })
    }),
  )
  const router = createMemoryRouter([
    {
      path: '/',
      element: (
        <ProjectAudienceDialog
          open
          onOpenChange={() => {}}
          projectId="p1"
          canEdit
          viewerEmail="owner@example.com"
          workspaceHd="example.com"
          defaults={[]}
          artifactCount={0}
        />
      ),
    },
  ])
  const container = document.createElement('div')
  document.body.appendChild(container)
  const root = createRoot(container)
  try {
    await act(async () => root.render(<RouterProvider router={router} />))
    await vi.waitFor(() =>
      expect(document.querySelector('[aria-label="Role"]')?.textContent).toBe(
        'Can post',
      ),
    )

    const input = document.querySelector<HTMLInputElement>(
      '[role="dialog"] input',
    )!
    await act(async () => {
      Object.getOwnPropertyDescriptor(
        HTMLInputElement.prototype,
        'value',
      )?.set?.call(input, 'member@example.com')
      input.dispatchEvent(new Event('input', { bubbles: true }))
    })
    await act(async () => buttonNamed('Add')!.click())
    await vi.waitFor(() => expect(buttonNamed('Save')).toBeDefined())
    await act(async () => buttonNamed('Save')!.click())

    await vi.waitFor(() =>
      expect(saves).toEqual([
        { addEntries: [{ email: 'member@example.com', role: 'contributor' }] },
      ]),
    )
  } finally {
    await act(async () => root.unmount())
    router.dispose()
  }
})
