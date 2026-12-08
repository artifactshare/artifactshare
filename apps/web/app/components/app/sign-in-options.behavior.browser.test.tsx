import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import { SignInOptions } from './sign-in-options'
import '~/app.css'

const network = vi.hoisted(() => {
  const state = {
    respond: (): Promise<Response> => new Promise(() => {}),
  }
  globalThis.fetch = (() => state.respond()) as typeof fetch
  return state
})

let root: Root | undefined
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

function mount() {
  const router = createMemoryRouter(
    [{ path: '/sign-in', element: <SignInOptions callbackURL="/" /> }],
    { initialEntries: ['/sign-in'] },
  )
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(
    <LocaleProvider locale="ja">
      <RouterProvider router={router} />
    </LocaleProvider>,
  )
}

test('a chosen provider shows it is on its way and holds both buttons', async () => {
  network.respond = () => new Promise(() => {})
  mount()
  await page.getByRole('button', { name: /Google/ }).click()
  const google = page.getByRole('button', { name: /Google に移動しています/ })
  await expect.element(google).toHaveAttribute('aria-busy', 'true')
  await expect.element(google).toHaveAttribute('aria-disabled', 'true')
  await expect.element(google).toHaveFocus()
  await expect
    .element(page.getByRole('button', { name: /Microsoft/ }))
    .toBeDisabled()
})

test('a provider that fails to start gives both buttons back', async () => {
  let fail: (response: Response) => void = () => {}
  network.respond = () => new Promise((resolve) => (fail = resolve))
  mount()
  await page.getByRole('button', { name: /Microsoft/ }).click()
  await expect
    .element(page.getByRole('button', { name: /Microsoft に移動しています/ }))
    .toHaveAttribute('aria-busy', 'true')
  await expect
    .element(page.getByRole('button', { name: /Google/ }))
    .toBeDisabled()
  fail(Response.json({ message: 'nope' }, { status: 500 }))
  await expect
    .element(page.getByRole('alert'))
    .toHaveTextContent('ログインできませんでした。もう一度お試しください。')
  await expect
    .element(page.getByRole('button', { name: 'Microsoft でログイン' }))
    .toBeEnabled()
  await expect
    .element(page.getByRole('button', { name: 'Google でログイン' }))
    .toBeEnabled()
})
