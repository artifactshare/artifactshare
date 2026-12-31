// @vitest-environment happy-dom
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider, useLoaderData } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import { LocaleProvider } from '~/hooks/use-t'
import type { AppSignIn } from '~/lib/installed-apps'
import ApiTokensPage from './ai-tools-page'

const signIn = (id: string, deviceName: string | null): AppSignIn => ({
  id,
  deviceName,
  appName: 'Artifact Share Meetings',
  signedInAt: '2026-01-01T00:00:00.000Z',
  lastUsedAt: '2026-01-02T00:00:00.000Z',
})

let container: HTMLDivElement
let root: Root
let signIns: AppSignIn[]

beforeEach(() => {
  container = document.createElement('div')
  document.body.appendChild(container)
  root = createRoot(container)
})

afterEach(async () => {
  await act(async () => root.unmount())
  container.remove()
})

function Page() {
  return (
    <ApiTokensPage
      loaderData={{
        tokens: [],
        createdToken: null,
        mcpConnections: [],
        cliFamilies: [],
        appSignIns: useLoaderData<AppSignIn[]>(),
      }}
    />
  )
}

async function open(initial: AppSignIn[]) {
  signIns = initial
  const router = createMemoryRouter(
    [
      {
        path: '/settings/tokens',
        loader: () => signIns,
        action: async ({ request }) => {
          const form = await request.formData()
          const id = form.get('signInId')
          signIns =
            form.get('intent') === 'sign-out-all-apps'
              ? []
              : signIns.filter((row) => row.id !== id)
          return { ok: true, code: 'revoked', intent: form.get('intent') }
        },
        Component: Page,
      },
    ],
    { initialEntries: ['/settings/tokens'] },
  )
  await act(async () =>
    root.render(
      <LocaleProvider locale="en">
        <TooltipProvider>
          <RouterProvider router={router} />
        </TooltipProvider>
      </LocaleProvider>,
    ),
  )
  await vi.waitFor(() => expect(container.textContent).toContain('API tokens'))
}

const dialog = () => document.querySelector('[role="alertdialog"]')

async function confirm(trigger: string, action: string) {
  await act(async () =>
    container.querySelector<HTMLButtonElement>(trigger)!.click(),
  )
  const text = dialog()!.textContent
  const button = [...dialog()!.querySelectorAll('button')].find(
    (item) => item.textContent === action,
  )!
  await act(async () => button.click())
  await vi.waitFor(() => expect(dialog()).toBeNull())
  return text
}

test('people without a signed-in app see no section for it', async () => {
  await open([])
  expect(container.textContent).not.toContain('Signed-in apps')
})

test('signing out computers one by one says what happened each time', async () => {
  await open([signIn('mac', 'Office Mac'), signIn('pc', null)])
  expect(await confirm('#sign-out-app-mac', 'Sign out')).toContain(
    'To stop it right away, use “Sign out all”',
  )
  expect(container.textContent).toContain(
    'Signed out the app on Office Mac. It will lose access within 15 minutes.',
  )
  expect(container.querySelector('#sign-out-app-mac')).toBeNull()

  const lastComputer = await confirm('#sign-out-app-pc', 'Sign out')
  expect(lastComputer).toContain('right away')
  expect(lastComputer).not.toContain('Sign out all')
  expect(container.textContent).toContain(
    'Signed out the app on Unnamed computer.',
  )
  expect(container.textContent).not.toContain('15 minutes')
  expect(container.textContent).toContain('No apps are signed in.')
})

test('signs out every computer at once', async () => {
  await open([signIn('mac', 'Office Mac'), signIn('pc', 'Home PC')])
  await confirm('#sign-out-all-apps-desktop', 'Sign out all')
  expect(container.textContent).toContain(
    'Signed out the app on every computer.',
  )
  expect(container.textContent).toContain('No apps are signed in.')
})
