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
    titleOverride: null as string | null,
    calls: [] as Array<{ method: string; body: Record<string, unknown> }>,
    respond: (): Promise<Response> =>
      Promise.resolve(Response.json({ id: 'file1' })),
    reload: (): Promise<void> => Promise.resolve(),
  }
  globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? 'GET'
    if (method === 'GET') return Response.json({})
    const body = JSON.parse(String(init?.body ?? '{}'))
    state.calls.push({ method, body })
    const response = await state.respond()
    if (response.ok) state.titleOverride = body.titleOverride
    return response
  }) as typeof fetch
  return state
})

let root: Root | undefined
let router: ReturnType<typeof createMemoryRouter> | undefined
beforeEach(() => {
  network.titleOverride = null
  network.calls = []
  network.respond = () => Promise.resolve(Response.json({ id: 'file1' }))
  network.reload = () => Promise.resolve()
})
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

type Stored = { id: string; titleOverride: string | null; derivedTitle: string }

function Harness() {
  const stored = useLoaderData<Stored>()
  const editTitle = useEditTitle(stored.id)
  return (
    <>
      <div className="flex items-center">
        <ViewerTitle
          canEditTitle
          editTitle={editTitle}
          stored={stored}
          title={stored.titleOverride ?? stored.derivedTitle}
        />
      </div>
      <button type="button">Comments</button>
    </>
  )
}

function mount() {
  router = createMemoryRouter(
    [
      {
        path: '/a/:id',
        element: <Harness />,
        loader: async ({ params }) => {
          await network.reload()
          return {
            id: params.id,
            titleOverride: params.id === 'file1' ? network.titleOverride : null,
            derivedTitle:
              params.id === 'file1' ? 'Q3 revenue summary' : 'Q4 plan',
          }
        },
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
const comments = () => page.getByRole('button', { name: 'Comments' })
const cancel = () => page.getByRole('button', { name: en['confirm.cancel'] })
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

test('a retry clears the earlier problem while it is saved', async () => {
  network.respond = () => Promise.resolve(new Response('', { status: 500 }))
  mount()
  await startEditing()
  await titleInput().fill('Q3 revenue summary (final)')
  await userEvent.keyboard('{Enter}')
  await expect
    .element(page.getByText(en['titleForm.failed']).first())
    .toBeInTheDocument()
  network.respond = () => new Promise(() => {})
  await userEvent.keyboard('{Enter}')
  await expect.element(titleInput()).toHaveAttribute('readonly')
  await expect
    .element(page.getByText(en['titleForm.failed']))
    .not.toBeInTheDocument()
})

test('the hint is shown under the field while editing, and an error takes its place without growing the form', async () => {
  network.respond = () =>
    Promise.resolve(Response.json({ error: 'not-found' }, { status: 404 }))
  mount()
  await startEditing()
  await expect.element(page.getByText(en['titleForm.hint'])).toBeVisible()
  const form = titleInput().element().closest('form')!
  const before = form.getBoundingClientRect().height
  await titleInput().fill('Q3 revenue summary (final)')
  await userEvent.keyboard('{Enter}')
  await expect
    .element(page.getByText(en['titleForm.notFound']).first())
    .toBeVisible()
  expect(form.getBoundingClientRect().height).toBe(before)
})

test('while saving, the row under the field says so', async () => {
  network.respond = () => new Promise(() => {})
  mount()
  await startEditing()
  await titleInput().fill('Q3 revenue summary (final)')
  await userEvent.keyboard('{Enter}')
  await expect.element(page.getByText(en['titleForm.saving'])).toBeVisible()
})

test('after a failed save, leaving the field does not send the same title again', async () => {
  network.respond = () => Promise.resolve(new Response('', { status: 500 }))
  mount()
  await startEditing()
  await titleInput().fill('Q3 revenue summary (final)')
  await userEvent.keyboard('{Enter}')
  await expect
    .element(page.getByText(en['titleForm.failed']).first())
    .toBeInTheDocument()
  await comments().click()
  await titleInput().click()
  await comments().click()
  await expect.element(titleInput()).toBeInTheDocument()
  expect(network.calls).toHaveLength(1)
  await titleInput().fill('Q3 revenue summary (v2)')
  await comments().click()
  await vi.waitFor(() => expect(network.calls).toHaveLength(2))
})

test('a visible Cancel button discards the edit without a request', async () => {
  mount()
  await startEditing()
  await titleInput().fill('Something else')
  await cancel().click()
  await expect.element(titleInput()).not.toBeInTheDocument()
  await expect.element(titleButton()).toHaveFocus()
  expect(network.calls).toHaveLength(0)
})

test.each(['', '   '])(
  'clearing a title the file never overrode (%j) sends nothing',
  async (typed) => {
    mount()
    await startEditing()
    await titleInput().fill(typed)
    await userEvent.keyboard('{Enter}')
    await expect.element(titleInput()).not.toBeInTheDocument()
    expect(network.calls).toHaveLength(0)
  },
)

test('the saved title is announced once the page shows it', async () => {
  let release = () => {}
  mount()
  await startEditing()
  await titleInput().fill('Q3 revenue summary (final)')
  network.reload = () =>
    new Promise((resolve) => {
      release = resolve
    })
  await userEvent.keyboard('{Enter}')
  await vi.waitFor(() => expect(network.calls).toHaveLength(1))
  await expect.element(titleInput()).toHaveAttribute('readonly')
  await expect
    .element(announcement(en['titleForm.saved']))
    .not.toBeInTheDocument()
  release()
  await expect.element(announcement(en['titleForm.saved'])).toBeInTheDocument()
  await expect.element(titleButton('Q3 revenue summary (final)')).toHaveFocus()
})

test('moving to another file leaves the title editor behind', async () => {
  mount()
  await startEditing()
  await router!.navigate('/a/file2')
  await expect.element(titleButton('Q4 plan')).toBeInTheDocument()
  await expect.element(titleInput()).not.toBeInTheDocument()
})
