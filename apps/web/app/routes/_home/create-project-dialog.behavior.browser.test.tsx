import { parseSubmission, report } from '@conform-to/react/future'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  createMemoryRouter,
  data,
  RouterProvider,
  useActionData,
} from 'react-router'
import { afterEach, expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import type { ProjectFormActionResult } from '~/components/app/project-form'
import { LocaleProvider } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import {
  expectKeptWithProblem,
  lostConnection,
  throughClientAction,
} from '~/test/interrupted-submission'
import { CreateProjectDialog } from './+components/create-project-dialog'
import { clientAction } from './_protected/projects'
import '~/app.css'

const PATH = '/projects'
const REQUIRED = 'プロジェクト名を入力してください。'
const CONFLICT = '同じ名前の有効なプロジェクトがすでに存在します。'
const CREATE_INTERRUPTED =
  '通信が途切れたため、プロジェクトが作成されている可能性があります。もう一度試す前に、このダイアログを閉じてプロジェクトの一覧を確かめてください。'

function Page() {
  const [open, setOpen] = useState(false)
  const result = useActionData<ProjectFormActionResult>()
  return (
    <CreateProjectDialog
      open={open}
      onOpenChange={setOpen}
      workspaceName="Sample Inc"
      actionResult={result ?? null}
    >
      <button type="button">新規作成</button>
    </CreateProjectDialog>
  )
}

let root: Root | undefined
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

async function mount(respond: (form: FormData) => Promise<unknown>) {
  const posted: FormData[] = []
  const router = createMemoryRouter(
    [
      {
        path: PATH,
        element: <Page />,
        action: throughClientAction(clientAction, async ({ request }) => {
          const form = await request.formData()
          posted.push(form)
          return respond(form)
        }),
      },
    ],
    { initialEntries: [PATH] },
  )
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () =>
    root?.render(
      <LocaleProvider locale="ja">
        <RouterProvider router={router} />
      </LocaleProvider>,
    ),
  )
  return posted
}

function nameTaken(form: FormData) {
  return data(
    {
      intent: 'create-project',
      result: report<TKey[]>(parseSubmission(form), {
        error: { fieldErrors: { name: ['project.errorNameConflict'] } },
      }),
    },
    { status: 409 },
  )
}

const opener = () => page.getByRole('button', { name: '新規作成' })
const dialog = () => page.getByRole('dialog')
const nameInput = () => dialog().getByRole('textbox', { name: '名前' })
const createButton = () => dialog().getByRole('button', { name: '新規作成' })

async function openDialog() {
  await opener().click()
  await expect.element(nameInput()).toBeVisible()
}

test('an empty name is checked in the dialog and focus goes to the name with its message', async () => {
  const posted = await mount(async () => null)
  await openDialog()
  await createButton().click()
  await expect.element(nameInput()).toHaveFocus()
  await expect.element(nameInput()).toHaveAttribute('aria-invalid', 'true')
  await expect.element(nameInput()).toHaveAccessibleDescription(REQUIRED)

  await nameInput().fill('   ')
  await createButton().click()
  await expect.element(nameInput()).toHaveFocus()
  await expect.element(nameInput()).toHaveAccessibleDescription(REQUIRED)
  expect(document.querySelectorAll('[role="alert"]')).toHaveLength(0)
  expect(posted).toHaveLength(0)

  await nameInput().fill('Roadmap')
  await expect.element(nameInput()).not.toHaveAttribute('aria-invalid')
  await expect.element(dialog().getByText(REQUIRED)).not.toBeInTheDocument()
})

test('a name the server finds taken is marked on the name field, and changing it clears the mark', async () => {
  const posted = await mount(async (form) => nameTaken(form))
  await openDialog()
  await nameInput().fill('Roadmap')
  const label = dialog().getByText('名前', { exact: true }).element()
  const typedColor = getComputedStyle(nameInput().element()).color
  expect(getComputedStyle(label).color).toBe(typedColor)
  await createButton().click()
  await expect.element(nameInput()).toHaveFocus()
  await expect.element(nameInput()).toHaveAttribute('aria-invalid', 'true')
  expect(getComputedStyle(nameInput().element()).color).toBe(typedColor)
  expect(getComputedStyle(label).color).not.toBe(typedColor)
  await expect.element(nameInput()).toHaveAccessibleDescription(CONFLICT)
  expect(document.querySelectorAll('[role="alert"]')).toHaveLength(0)
  expect(posted).toHaveLength(1)
  expect(posted[0]?.get('intent')).toBe('create-project')
  expect(posted[0]?.get('name')).toBe('Roadmap')

  await nameInput().fill('Roadmap 2')
  await expect.element(nameInput()).not.toHaveAttribute('aria-invalid')
  await expect.element(dialog().getByText(CONFLICT)).not.toBeInTheDocument()
})

test('when the connection drops while creating, the dialog keeps the name and audience and says the project may exist', async () => {
  const posted = await mount(lostConnection)
  await openDialog()
  await nameInput().fill('Roadmap')
  const audience = dialog().getByRole('radio').nth(1)
  await audience.click()
  await createButton().click()
  await expectKeptWithProblem({
    field: nameInput(),
    value: 'Roadmap',
    submit: createButton(),
    message: CREATE_INTERRUPTED,
  })
  await expect.element(dialog()).toBeVisible()
  await expect.element(audience).toBeChecked()
  await expect.element(nameInput()).not.toHaveAttribute('aria-invalid')
  expect(posted).toHaveLength(1)
})

test('closing returns focus to the opener, and opening again shows a clean form', async () => {
  await mount(async (form) => nameTaken(form))
  await openDialog()
  await nameInput().fill('Roadmap')
  await createButton().click()
  await expect.element(nameInput()).toHaveAccessibleDescription(CONFLICT)

  await userEvent.keyboard('{Escape}')
  await expect.element(dialog()).not.toBeInTheDocument()
  await expect.element(opener()).toHaveFocus()

  await openDialog()
  await expect.element(nameInput()).toHaveValue('')
  await expect.element(nameInput()).not.toHaveAttribute('aria-invalid')
  await expect.element(dialog().getByText(CONFLICT)).not.toBeInTheDocument()

  await dialog().getByRole('button', { name: 'キャンセル' }).click()
  await expect.element(dialog()).not.toBeInTheDocument()
  await expect.element(opener()).toHaveFocus()
})

test('two clicks on Create in the same moment send one request', async () => {
  const held: Array<() => void> = []
  const release = () => held.forEach((resolve) => resolve())
  const posted = await mount(async (form) => {
    await new Promise<void>((resolve) => held.push(resolve))
    return nameTaken(form)
  })
  await openDialog()
  await nameInput().fill('Roadmap')
  const button = createButton().element()
  button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  button.dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await expect
    .element(dialog().getByRole('button', { name: '作成しています…' }))
    .toHaveAttribute('aria-disabled', 'true')
  await expect.poll(() => posted.length).toBeGreaterThan(0)
  release()
  await expect.element(nameInput()).toHaveAccessibleDescription(CONFLICT)
  expect(posted).toHaveLength(1)
})

test('while the project is being created, the dialog stays open, the button keeps focus, and one request goes out', async () => {
  let release: () => void = () => {}
  const posted = await mount(async (form) => {
    await new Promise<void>((resolve) => (release = resolve))
    return nameTaken(form)
  })
  await openDialog()
  await nameInput().fill('Roadmap')
  await createButton().click()
  const pending = dialog().getByRole('button', { name: '作成しています…' })
  await expect.element(pending).toHaveAttribute('aria-disabled', 'true')
  await expect.element(pending).toHaveFocus()
  await expect
    .element(dialog().getByRole('status'))
    .toHaveTextContent('作成しています…')
  expect(pending.element().closest('form')?.getAttribute('aria-busy')).toBe(
    'true',
  )
  const cancel = dialog().getByRole('button', { name: 'キャンセル' })
  await expect.element(cancel).toHaveAttribute('aria-disabled', 'true')
  await expect
    .element(dialog().getByRole('button', { name: '閉じる' }))
    .toHaveAttribute('aria-disabled', 'true')
  await expect.element(nameInput()).toHaveAttribute('readonly')
  expect(getComputedStyle(nameInput().element()).opacity).toBe('0.5')
  for (const radio of dialog().getByRole('radio').elements())
    expect(radio).toBeDisabled()

  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard('{Escape}')
  cancel.element().dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await expect.element(dialog()).toBeVisible()
  await expect.poll(() => posted.length).toBe(1)

  release()
  await expect.element(nameInput()).toHaveFocus()
  await expect.element(nameInput()).toHaveAccessibleDescription(CONFLICT)
  await expect.element(createButton()).not.toHaveAttribute('aria-disabled')
  await expect.element(cancel).not.toHaveAttribute('aria-disabled')
  await expect.element(nameInput()).not.toHaveAttribute('readonly')
  expect(getComputedStyle(nameInput().element()).opacity).toBe('1')
  expect(posted).toHaveLength(1)
})
