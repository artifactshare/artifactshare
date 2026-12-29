import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { AppToaster } from '~/components/app/app-toaster'
import { LocaleProvider } from '~/hooks/use-t'
import en from '~/i18n/en.json'
import type { FileRowData } from '~/lib/file-row-data'
import { MAX_TITLE_OVERRIDE_LENGTH } from '~/lib/product-contracts'
import {
  FileRowDialogs,
  useFileRowActions,
} from './+components/file-row-dialogs'
import { FileRowMenu } from './+components/file-row-menu'
import '~/app.css'

const network = vi.hoisted(() => {
  const state = {
    calls: [] as Array<{ method: string; body: Record<string, unknown> }>,
    respond: (): Promise<Response> =>
      Promise.resolve(Response.json({ id: 'file1' })),
  }
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = new Request(input, init)
    if (request.method === 'GET') return Response.json({})
    const text = await request.text()
    state.calls.push({
      method: request.method,
      body: text ? JSON.parse(text) : {},
    })
    return state.respond()
  }) as typeof fetch
  return state
})

const file = {
  id: 'file1',
  fileName: 'q3.html',
  derivedTitle: 'Q3 revenue summary',
  titleOverride: null,
} as FileRowData

let root: Root | undefined
beforeEach(() => {
  network.calls = []
  network.respond = () => Promise.resolve(Response.json({ id: 'file1' }))
})
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

function Harness() {
  const actions = useFileRowActions()
  return (
    <>
      <FileRowMenu
        onCopyUrl={() => {}}
        onAction={(action) => actions.open(action, file)}
      />
      <FileRowDialogs active={actions.active} onClose={actions.close} />
      <AppToaster />
    </>
  )
}

function mount() {
  const router = createMemoryRouter(
    [{ path: '/files', element: <Harness />, loader: () => null }],
    { initialEntries: ['/files'] },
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

const more = () => page.getByRole('button', { name: en['vw.more'] })
const dialog = () => page.getByRole('dialog', { name: en['menu.rename'] })
const titleInput = () =>
  dialog().getByRole('textbox', { name: en['vw.editTitleInputLabel'] })
const save = () => dialog().getByRole('button', { name: /^Save/ })
const announcement = (text: string) =>
  page.getByRole('status').filter({ hasText: text })

async function openRename() {
  await more().click()
  await page.getByRole('menuitem', { name: en['fileRowMenu.rename'] }).click()
  await expect.element(titleInput()).toHaveFocus()
}

async function openRenameWithKeyboard() {
  await expect.element(more()).toBeInTheDocument()
  more().element().focus()
  await userEvent.keyboard('{Enter}')
  const rename = page.getByRole('menuitem', { name: en['fileRowMenu.rename'] })
  await expect.element(rename).toBeInTheDocument()
  await userEvent.keyboard('{ArrowDown}')
  await expect.element(rename).toHaveFocus()
  await userEvent.keyboard('{Enter}')
  await expect.element(titleInput()).toHaveFocus()
  await vi.waitFor(() =>
    expect(document.querySelector('[role="menu"]')).toBeNull(),
  )
}

function describedText(element: Element) {
  return element
    .getAttribute('aria-describedby')!
    .split(' ')
    .map((id) => document.getElementById(id)?.textContent)
    .join(' ')
}

test('names the file, labels the field, and keeps the hint visible', async () => {
  mount()
  await openRename()
  await expect
    .element(dialog())
    .toHaveAccessibleDescription(
      'Change the title shown for “Q3 revenue summary”.',
    )
  await expect.element(titleInput()).toHaveValue('Q3 revenue summary')
  expect(describedText(titleInput().element())).toBe(en['titleForm.hint'])
})

test('a pasted title over the limit stays whole and is explained without a request', async () => {
  mount()
  await openRename()
  const long = 'Quarterly revenue '.repeat(14)
  await titleInput().fill(long)
  await expect.element(titleInput()).toHaveValue(long)
  await expect
    .element(dialog().getByText(`${long.trim().length} / 200`))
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

test('saving holds the dialog open, read-only, and sends one request', async () => {
  network.respond = () => new Promise(() => {})
  mount()
  await openRename()
  await titleInput().fill('Q3 revenue summary (final)')
  await save().click()
  await expect
    .element(dialog().getByRole('button', { name: /^Saving…/ }))
    .toHaveAttribute('aria-disabled', 'true')
  await expect.element(titleInput()).toHaveAttribute('readonly')
  await titleInput().click()
  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard('{Escape}')
  await expect.element(dialog()).toHaveAttribute('data-state', 'open')
  for (const name of [en['confirm.cancel'], en['common.close']]) {
    dialog().getByRole('button', { name, exact: true }).element().focus()
    await userEvent.keyboard('{Enter}')
    await expect.element(dialog()).toHaveAttribute('data-state', 'open')
  }
  expect(network.calls).toEqual([
    { method: 'PATCH', body: { titleOverride: 'Q3 revenue summary (final)' } },
  ])
})

test('a network failure is shown above the buttons and describes Save, which takes focus', async () => {
  network.respond = () => Promise.reject(new TypeError('Failed to fetch'))
  mount()
  await openRename()
  await titleInput().fill('Q3 revenue summary (final)')
  await userEvent.keyboard('{Enter}')
  await expect
    .element(dialog().getByText(en['form.offline']).first())
    .toBeInTheDocument()
  await expect.element(save()).toHaveFocus()
  expect(describedText(save().element())).toBe(en['form.offline'])
  expect(describedText(titleInput().element())).not.toContain(
    en['form.offline'],
  )
  await expect.element(titleInput()).not.toHaveAttribute('aria-invalid')
  await expect.element(titleInput()).toHaveValue('Q3 revenue summary (final)')
})

test('a retry clears the earlier problem while it is saved', async () => {
  network.respond = () => Promise.resolve(new Response('', { status: 500 }))
  mount()
  await openRename()
  await titleInput().fill('Q3 revenue summary (final)')
  await save().click()
  await expect
    .element(dialog().getByText(en['titleForm.failed']).first())
    .toBeInTheDocument()
  network.respond = () => new Promise(() => {})
  await save().click()
  await expect
    .element(dialog().getByRole('button', { name: /^Saving…/ }))
    .toBeInTheDocument()
  await expect
    .element(dialog().getByText(en['titleForm.failed']))
    .not.toBeInTheDocument()
})

test('Escape returns focus to the row More button that opened the menu', async () => {
  mount()
  await openRenameWithKeyboard()
  await userEvent.keyboard('{Escape}')
  await expect.element(dialog()).not.toBeInTheDocument()
  await expect.element(more()).toHaveFocus()
})

test('after a save the dialog closes, focus goes back to More, and the save is announced', async () => {
  mount()
  await openRenameWithKeyboard()
  await titleInput().fill('Q3 revenue summary (final)')
  await userEvent.keyboard('{Enter}')
  await expect.element(dialog()).not.toBeInTheDocument()
  await expect.element(more()).toHaveFocus()
  await expect
    .element(page.getByText(en['titleForm.saved']))
    .toBeInTheDocument()
  expect(network.calls).toHaveLength(1)
})

test.each(['', '   '])(
  'clearing a title the file never overrode (%j) closes without a request',
  async (typed) => {
    mount()
    await openRename()
    await titleInput().fill(typed)
    await userEvent.keyboard('{Enter}')
    await expect.element(dialog()).not.toBeInTheDocument()
    expect(network.calls).toHaveLength(0)
  },
)

test('saving the unchanged title closes without a request', async () => {
  mount()
  await openRename()
  await userEvent.keyboard('{Enter}')
  await expect.element(dialog()).not.toBeInTheDocument()
  expect(network.calls).toHaveLength(0)
})
