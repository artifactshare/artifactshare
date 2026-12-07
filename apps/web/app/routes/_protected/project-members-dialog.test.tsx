// @vitest-environment happy-dom
import { act, type ComponentProps } from 'react'
import { createRoot } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { ProjectMembersDialog } from './+components/project-members-dialog'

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

type ShareDefault = ComponentProps<
  typeof ProjectMembersDialog
>['defaults'][number]

function stubShareDefaultsApi(lookupEntries: unknown[] = []) {
  const saves: unknown[] = []
  vi.stubGlobal(
    'fetch',
    vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const body = init?.body ? JSON.parse(String(init.body)) : null
      if (!String(input).endsWith('/share-defaults'))
        return Response.json({ candidates: [] })
      if (body?.action === 'lookup')
        return Response.json({ entries: lookupEntries })
      saves.push(body)
      return Response.json({ ok: true })
    }),
  )
  return saves
}

async function renderDialog(
  defaults: ShareDefault[],
  run: () => Promise<void>,
) {
  const router = createMemoryRouter([
    {
      path: '/',
      element: (
        <ProjectMembersDialog
          open
          onOpenChange={() => {}}
          projectId="p1"
          projectName="Weekly report"
          canEdit
          viewerEmail="owner@example.com"
          workspaceHd="example.com"
          defaults={defaults}
          artifactCount={0}
          currentUser={{
            id: 'owner',
            name: 'Owner',
            email: 'owner@example.com',
          }}
          bots={null}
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
    await run()
  } finally {
    await act(async () => root.unmount())
    router.dispose()
  }
}

async function addEmail(email: string) {
  const input = document.querySelector<HTMLInputElement>(
    '[role="dialog"] input',
  )!
  await act(async () => {
    Object.getOwnPropertyDescriptor(
      HTMLInputElement.prototype,
      'value',
    )?.set?.call(input, email)
    input.dispatchEvent(new Event('input', { bubbles: true }))
  })
  await act(async () => buttonNamed('Add')!.click())
}

function rowFor(email: string) {
  return [...document.querySelectorAll('[role="dialog"] li')].find((row) =>
    row.textContent?.includes(email),
  )
}

test('an editor adds a member with the role picker set to Can post', async () => {
  const saves = stubShareDefaultsApi()
  await renderDialog([], async () => {
    await addEmail('member@example.com')
    await vi.waitFor(() => expect(buttonNamed('Save')).toBeDefined())
    await act(async () => buttonNamed('Save')!.click())

    await vi.waitFor(() =>
      expect(saves).toEqual([
        { addEntries: [{ email: 'member@example.com', role: 'contributor' }] },
      ]),
    )
  })
})

test('a person from another workspace is added as view only with no role picker', async () => {
  const saves = stubShareDefaultsApi([
    {
      email: 'client@client.example',
      user: { id: 'client', name: 'Client', image: null, kind: 'human' },
      outside: true,
    },
  ])
  await renderDialog([], async () => {
    await addEmail('client@client.example')
    await vi.waitFor(() =>
      expect(rowFor('client@client.example')?.textContent).toContain(
        'View only',
      ),
    )
    expect(
      rowFor('client@client.example')?.querySelector('[aria-label="Role"]'),
    ).toBeNull()

    await act(async () => buttonNamed('Save')!.click())

    await vi.waitFor(() =>
      expect(saves).toEqual([
        { addEntries: [{ email: 'client@client.example', role: 'viewer' }] },
      ]),
    )
  })
})

test('a member from another workspace shows view only while a teammate keeps the role picker', async () => {
  stubShareDefaultsApi()
  await renderDialog(
    [
      {
        id: 'd1',
        email: 'client@client.example',
        createdAt: '2026-01-01T00:00:00.000Z',
        role: 'viewer',
        invited: false,
        isExternal: true,
        outside: true,
        user: { id: 'client', name: 'Client', image: null, kind: 'human' },
      },
      {
        id: 'd2',
        email: 'teammate@example.com',
        createdAt: '2026-01-01T00:00:00.000Z',
        role: 'contributor',
        invited: false,
        isExternal: false,
        outside: false,
        user: { id: 'teammate', name: 'Teammate', image: null, kind: 'human' },
      },
    ],
    async () => {
      const client = rowFor('client@client.example')
      expect(client?.textContent).toContain('View only')
      expect(client?.querySelector('[aria-label="Role"]')).toBeNull()
      expect(
        rowFor('teammate@example.com')?.querySelector('[aria-label="Role"]')
          ?.textContent,
      ).toBe('Can post')
      expect(document.body.textContent).toContain(
        '1 person is outside your company. They can only view files.',
      )
    },
  )
})
