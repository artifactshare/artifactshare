import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider, useLoaderData } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import en from '~/i18n/en.json'
import { MAX_TITLE_OVERRIDE_LENGTH } from '~/lib/product-contracts'
import { useEditTitle } from '../+hooks/use-edit-title'
import { ViewerTitle } from './viewer-title'
import '~/app.css'

const network = vi.hoisted(() => {
  const state = {
    title: 'Q3 revenue summary',
    calls: [] as Array<{ method: string; body: Record<string, unknown> }>,
    respond: (): Promise<Response> =>
      Promise.resolve(Response.json({ id: 'file1' })),
  }
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (method === 'GET') return Response.json({})
    const body = JSON.parse(String(init?.body ?? '{}'))
    state.calls.push({ method, body })
    const response = await state.respond()
    if (response.ok) state.title = body.titleOverride ?? 'q3.html'
    return response
  }) as typeof fetch
  return state
})

let root: Root | undefined
beforeEach(() => {
  network.title = 'Q3 revenue summary'
  network.calls = []
  network.respond = () => Promise.resolve(Response.json({ id: 'file1' }))
})
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

function Harness() {
  const { title } = useLoaderData<{ title: string }>()
  const editTitle = useEditTitle('file1')
  return (
    <>
      <div className="flex items-center">
        <ViewerTitle
          canEditTitle
          editTitle={editTitle}
          current={title}
          title={title}
        />
      </div>
      <button type="button">Comments</button>
    </>
  )
}

function mount() {
  const router = createMemoryRouter(
    [
      {
        path: '/a/file1',
        element: <Harness />,
        loader: () => ({ title: network.title }),
      },
    ],
    { initialEntries: ['/a/file1'] },
  )
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(
    <LocaleProvider locale="en">
      <RouterProvider router={router} />
    </LocaleProvider>,
  )
}

const heading = () => page.getByRole('heading', { level: 1 })
const titleButton = (name = 'Q3 revenue summary') =>
  page.getByRole('button', { name, exact: true })
const titleInput = () =>
  page.getByRole('textbox', { name: en['vw.editTitleInputLabel'] })
const announcement = (text: string) =>
  page.getByRole('status').filter({ hasText: text })

async function startEditing() {
  await titleButton().click()
  await expect.element(titleInput()).toHaveFocus()
}

function describedText(element: Element) {
  return (element.getAttribute('aria-describedby') ?? '')
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ')
}

test('the page heading is named by the title, and its button is described as the editor', async () => {
  mount()
  await expect.element(heading()).toHaveAccessibleName('Q3 revenue summary')
  await expect
    .element(titleButton())
    .toHaveAccessibleDescription(en['titleForm.editHint'])
  await titleButton().click()
  await expect.element(titleInput()).toHaveFocus()
  await expect.element(titleInput()).toHaveValue('Q3 revenue summary')
  await expect.element(heading()).toHaveAccessibleName('Q3 revenue summary')
  expect(describedText(titleInput().element())).toBe(en['titleForm.hint'])
})

test('Enter, Enter again, and leaving the field send one request, then the saved title is announced', async () => {
  let finish = (_response: Response) => {}
  network.respond = () =>
    new Promise((resolve) => {
      finish = resolve
    })
  mount()
  await startEditing()
  await titleInput().fill('Q3 revenue summary (final)')
  await userEvent.keyboard('{Enter}')
  await expect.element(titleInput()).toHaveAttribute('readonly')
  expect(titleInput().element().closest('form')).toHaveAttribute(
    'aria-busy',
    'true',
  )
  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard('{Escape}')
  await page.getByRole('button', { name: 'Comments' }).click()
  await page.getByRole('button', { name: 'Comments' }).click()
  await expect.element(titleInput()).toBeInTheDocument()
  expect(network.calls).toEqual([
    { method: 'PATCH', body: { titleOverride: 'Q3 revenue summary (final)' } },
  ])
  finish(Response.json({ id: 'file1' }))
  await expect.element(titleInput()).not.toBeInTheDocument()
  await expect.element(announcement(en['titleForm.saved'])).toBeInTheDocument()
  await expect
    .element(heading())
    .toHaveAccessibleName('Q3 revenue summary (final)')
  expect(network.calls).toHaveLength(1)
})

test('Enter saves and returns focus to the title', async () => {
  mount()
  await startEditing()
  await titleInput().fill('Q3 revenue summary (final)')
  await userEvent.keyboard('{Enter}')
  await expect.element(titleButton('Q3 revenue summary (final)')).toHaveFocus()
  await expect.element(announcement(en['titleForm.saved'])).toBeInTheDocument()
})

test('Escape discards the edit without a request and returns focus to the title', async () => {
  mount()
  await startEditing()
  await titleInput().fill('Something else')
  await userEvent.keyboard('{Escape}')
  await expect.element(titleInput()).not.toBeInTheDocument()
  await expect.element(titleButton()).toHaveFocus()
  expect(network.calls).toHaveLength(0)
})

test('leaving an unchanged title closes the field without a request', async () => {
  mount()
  await startEditing()
  await page.getByRole('button', { name: 'Comments' }).click()
  await expect.element(titleInput()).not.toBeInTheDocument()
  await expect
    .element(page.getByRole('button', { name: 'Comments' }))
    .toHaveFocus()
  expect(network.calls).toHaveLength(0)
})

test('a pasted title over the limit stays whole and is explained without a request', async () => {
  mount()
  await startEditing()
  const long = 'Quarterly revenue '.repeat(14)
  await titleInput().fill(long)
  await expect.element(titleInput()).toHaveValue(long)
  await expect
    .element(page.getByText(`${long.trim().length} / 200`))
    .toBeInTheDocument()
  await userEvent.keyboard('{Enter}')
  const tooLong = en['form.tooLong'].replace(
    '{max}',
    String(MAX_TITLE_OVERRIDE_LENGTH),
  )
  await expect.element(titleInput()).toHaveAttribute('aria-invalid', 'true')
  expect(describedText(titleInput().element())).toContain(tooLong)
  await expect.element(titleInput()).toHaveFocus()
  await expect.element(announcement(tooLong)).toBeInTheDocument()
  expect(network.calls).toHaveLength(0)
})

test('a network failure keeps the field open with the error and focus in it', async () => {
  network.respond = () => Promise.reject(new TypeError('Failed to fetch'))
  mount()
  await startEditing()
  await titleInput().fill('Q3 revenue summary (final)')
  await userEvent.keyboard('{Enter}')
  await expect
    .element(page.getByText(en['form.offline']).first())
    .toBeInTheDocument()
  await expect.element(titleInput()).toHaveFocus()
  await expect.element(titleInput()).not.toHaveAttribute('readonly')
  await expect.element(titleInput()).not.toHaveAttribute('aria-invalid')
  await expect.element(titleInput()).toHaveValue('Q3 revenue summary (final)')
  expect(describedText(titleInput().element())).toContain(en['form.offline'])
  await expect.element(announcement(en['form.offline'])).toBeInTheDocument()
})

test('a refusal from the server is explained in the field', async () => {
  network.respond = () =>
    Promise.resolve(Response.json({ error: 'forbidden' }, { status: 403 }))
  mount()
  await startEditing()
  await titleInput().fill('Q3 revenue summary (final)')
  await userEvent.keyboard('{Enter}')
  await expect
    .element(page.getByText(en['titleForm.forbidden']).first())
    .toBeInTheDocument()
  expect(describedText(titleInput().element())).toContain(
    en['titleForm.forbidden'],
  )
  await expect.element(titleInput()).toHaveFocus()
})
