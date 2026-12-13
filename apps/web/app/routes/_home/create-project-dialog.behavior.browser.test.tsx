import { parseSubmission, report } from '@conform-to/react/future'
import { act, useState } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  createMemoryRouter,
  data,
  Link,
  redirect,
  RouterProvider,
  useActionData,
  useFetcher,
  useLoaderData,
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
import {
  ProjectReplayedNotice,
  useReplayedNotice,
} from '../_protected/+components/project-replayed-notice'
import { CreateProjectDialog } from './+components/create-project-dialog'
import { clientAction } from './_protected/projects'
import '~/app.css'

const PATH = '/projects'
const REQUIRED = 'プロジェクト名を入力してください。'
const CONFLICT = '同じ名前の有効なプロジェクトがすでに存在します。'
const CREATE_INTERRUPTED =
  '通信が途切れたため、プロジェクトが作成されている可能性があります。もう一度試しても、二重には作成されません。'
const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/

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

const REPLAYED =
  '「Project p1」は最初の操作で作成済みだったので、それを開きました。'
let replayedFor: string | null = null
let projectLoads = 0

function ProjectPage() {
  const { id, replayed } = useLoaderData<{ id: string; replayed: boolean }>()
  const shown = useReplayedNotice(id, replayed)
  const seen = useFetcher()
  return (
    <main>
      <h1>{`Project ${id}`}</h1>
      {shown ? <ProjectReplayedNotice name={`Project ${id}`} /> : null}
      <seen.Form method="post">
        <button type="submit">既読にする</button>
      </seen.Form>
      <Link to={`${PATH}/p2`}>別のプロジェクト</Link>
      <Link to={`${PATH}/p1`}>戻る</Link>
    </main>
  )
}

let root: Root | undefined
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
  replayedFor = null
  projectLoads = 0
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
      {
        path: `${PATH}/:id`,
        element: <ProjectPage />,
        loader: ({ params }) => {
          projectLoads += 1
          const replayed = replayedFor === params.id
          if (replayed) replayedFor = null
          return { id: params.id, replayed }
        },
        action: () => null,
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

test('a create whose answer was lost goes, on the retry, to the project the first try made', async () => {
  const made = new Set<string>()
  const posted = await mount(async (form) => {
    const key = String(form.get('idempotencyKey'))
    if (made.has(key)) {
      replayedFor = 'p1'
      return redirect(`${PATH}/p1`)
    }
    made.add(key)
    return lostConnection()
  })
  await openDialog()
  await nameInput().fill('Roadmap')
  await createButton().click()
  await expectKeptWithProblem({
    field: nameInput(),
    value: 'Roadmap',
    submit: createButton(),
    message: CREATE_INTERRUPTED,
  })

  await createButton().click()
  await expect
    .element(page.getByRole('heading', { name: 'Project p1' }))
    .toBeVisible()
  expect(posted).toHaveLength(2)
  expect(posted[0]?.get('idempotencyKey')).toMatch(UUID)
  expect(posted[1]?.get('idempotencyKey')).toBe(
    posted[0]?.get('idempotencyKey'),
  )

  const notice = page.getByRole('status').filter({ hasText: REPLAYED })
  await expect.element(notice).toHaveFocus()
  await expect.element(notice).toHaveTextContent(REPLAYED)

  const loads = projectLoads
  await page.getByRole('button', { name: '既読にする' }).click()
  await expect.poll(() => projectLoads).toBe(loads + 1)
  await expect.element(notice).toBeVisible()

  await page.getByRole('link', { name: '別のプロジェクト' }).click()
  await expect
    .element(page.getByRole('heading', { name: 'Project p2' }))
    .toBeVisible()
  await expect.element(page.getByText(REPLAYED)).not.toBeInTheDocument()
  await page.getByRole('link', { name: '戻る' }).click()
  await expect
    .element(page.getByRole('heading', { name: 'Project p1' }))
    .toBeVisible()
  await expect.element(page.getByText(REPLAYED)).not.toBeInTheDocument()
})

test('a create that goes through opens the project with no notice', async () => {
  await mount(async () => redirect(`${PATH}/p1`))
  await openDialog()
  await nameInput().fill('Roadmap')
  await createButton().click()
  await expect
    .element(page.getByRole('heading', { name: 'Project p1' }))
    .toBeVisible()
  await expect.element(page.getByText(REPLAYED)).not.toBeInTheDocument()
})

test('each opening of the dialog sends its own key', async () => {
  const posted = await mount(async (form) => nameTaken(form))
  await openDialog()
  await nameInput().fill('Roadmap')
  await createButton().click()
  await expect.element(nameInput()).toHaveAccessibleDescription(CONFLICT)
  await createButton().click()
  await expect.poll(() => posted.length).toBe(2)
  await userEvent.keyboard('{Escape}')
  await expect.element(dialog()).not.toBeInTheDocument()

  await openDialog()
  await nameInput().fill('Roadmap 2')
  await createButton().click()
  await expect.poll(() => posted.length).toBe(3)
  const keys = posted.map((form) => form.get('idempotencyKey'))
  expect(keys[0]).toMatch(UUID)
  expect(keys[1]).toBe(keys[0])
  expect(keys[2]).toMatch(UUID)
  expect(keys[2]).not.toBe(keys[0])
})
