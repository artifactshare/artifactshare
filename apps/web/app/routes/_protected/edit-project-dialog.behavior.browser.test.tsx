import { parseSubmission, report } from '@conform-to/react/future'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  createMemoryRouter,
  data,
  redirect,
  RouterProvider,
} from 'react-router'
import { afterEach, expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import {
  expectKeptWithProblem,
  lostConnection,
  throughClientAction,
} from '~/test/interrupted-submission'
import ProjectDetail, { clientAction } from './projects.$id'
import type { Route } from './+types/projects.$id'
import '~/app.css'

const PATH = '/projects/proj1'
const CONFLICT = '同じ名前の有効なプロジェクトがすでに存在します。'
const REQUIRED = 'プロジェクト名を入力してください。'
const INTERRUPTED =
  '通信が途切れました。接続を確認して、もう一度お試しください。'

function memberPage(description: string | null) {
  return {
    access: 'member',
    replayed: false,
    project: {
      id: 'proj1',
      name: 'Weekly report',
      description,
      baseVisibility: 'workspace',
      workspaceDefaultRole: 'contributor',
      fileCount: 0,
      createdById: 'u1',
      createdByName: 'Ren',
      createdByEmail: 'ren@example.com',
      createdByImage: null,
      fileUpdatedAt: null,
      archivedAt: null,
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
    },
    user: {
      id: 'u1',
      email: 'ren@example.com',
      name: 'Ren',
      image: null,
      initial: 'R',
    },
    workspaceId: 'w1',
    workspaceName: 'Sample Inc',
    workspaceHd: null,
    defaultVisibility: 'workspace',
    availableVisibilities: ['workspace', 'private'],
    linkSharingAvailable: false,
    files: [],
    shareDefaults: [],
    slackChannel: undefined,
    canUpload: false,
    canEditProject: true,
    projectBots: null,
    projectArtifactCount: 0,
    projectActivity: {
      pins: [],
      feed: [],
      ranking: [],
      now: '2026-12-12T00:00:00.000Z',
      participants: { count: 1, top: [] },
      joined: true,
    },
    defaultSkill: null,
  } satisfies Route.ComponentProps['loaderData']
}

let root: Root | undefined
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

async function mount(
  respond: (form: FormData) => Promise<unknown>,
  description: string | null = 'Plans',
) {
  const saves: FormData[] = []
  const router = createMemoryRouter(
    [
      {
        path: '/projects/:id',
        element: <ProjectDetail loaderData={memberPage(description)} />,
        action: throughClientAction(clientAction, async ({ request }) => {
          const form = await request.formData()
          if (form.get('intent') !== 'update-project') return null
          saves.push(form)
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
  return saves
}

function nameTaken(form: FormData) {
  return data(
    {
      intent: 'update-project',
      result: report<TKey[]>(parseSubmission(form), {
        error: { fieldErrors: { name: ['project.errorNameConflict'] } },
      }),
    },
    { status: 409 },
  )
}

const menuButton = () =>
  page.getByRole('button', { name: 'プロジェクトメニュー' })
const dialog = () => page.getByRole('dialog')
const nameInput = () => dialog().getByRole('textbox', { name: '名前' })
const saveButton = () => dialog().getByRole('button', { name: '保存' })

async function openFromMenu() {
  await menuButton().click()
  await page.getByRole('menuitem', { name: '編集' }).click()
  await expect.element(nameInput()).toBeVisible()
}

test('a name the server finds taken stays on the name field and the dialog stays open', async () => {
  const saves = await mount(async (form) => nameTaken(form))
  await openFromMenu()
  await nameInput().fill('   ')
  await saveButton().click()
  await expect.element(nameInput()).toHaveFocus()
  await expect.element(nameInput()).toHaveAccessibleDescription(REQUIRED)
  expect(saves).toHaveLength(0)

  await nameInput().fill('Roadmap')
  await saveButton().click()
  await expect.element(nameInput()).toHaveFocus()
  await expect.element(nameInput()).toHaveAttribute('aria-invalid', 'true')
  await expect.element(nameInput()).toHaveAccessibleDescription(CONFLICT)
  expect(document.querySelectorAll('[role="alert"]')).toHaveLength(0)
  expect(saves).toHaveLength(1)
  expect(saves[0]?.get('name')).toBe('Roadmap')
  expect(saves[0]?.get('description')).toBe('Plans')

  await userEvent.keyboard('{Escape}')
  await expect.element(dialog()).not.toBeInTheDocument()
  await expect.element(menuButton()).toHaveFocus()
  await openFromMenu()
  await expect.element(nameInput()).toHaveValue('Weekly report')
  await expect.element(nameInput()).not.toHaveAttribute('aria-invalid')
  await expect.element(dialog().getByText(CONFLICT)).not.toBeInTheDocument()
})

test('when the connection drops while saving, the dialog keeps both edits, and Save works again', async () => {
  let answered = 0
  const saves = await mount(async () =>
    ++answered === 1 ? lostConnection() : redirect(PATH),
  )
  await openFromMenu()
  const description = dialog().getByRole('textbox', { name: '説明' })
  await nameInput().fill('Weekly notes')
  await description.fill('Plans for the quarter')
  await saveButton().click()
  await expectKeptWithProblem({
    field: nameInput(),
    value: 'Weekly notes',
    submit: saveButton(),
    message: INTERRUPTED,
  })
  await expect.element(description).toHaveValue('Plans for the quarter')
  await expect.element(dialog()).toBeVisible()

  await saveButton().click()
  await expect.element(dialog()).not.toBeInTheDocument()
  expect(saves.map((form) => form.get('name'))).toEqual([
    'Weekly notes',
    'Weekly notes',
  ])
})

test('while saving the dialog cannot be closed; after the save it closes and focus goes to the project menu', async () => {
  let release: () => void = () => {}
  const saves = await mount(async () => {
    await new Promise<void>((resolve) => (release = resolve))
    return redirect(PATH)
  })
  await openFromMenu()
  await nameInput().fill('Weekly notes')
  await saveButton().click()
  const pending = dialog().getByRole('button', { name: '保存しています…' })
  await expect.element(pending).toHaveAttribute('aria-disabled', 'true')
  await expect.element(pending).toHaveFocus()
  await expect
    .element(dialog().getByRole('status'))
    .toHaveTextContent('保存しています…')
  const cancel = dialog().getByRole('button', { name: 'キャンセル' })
  await expect.element(cancel).toHaveAttribute('aria-disabled', 'true')
  await expect
    .element(dialog().getByRole('button', { name: '閉じる' }))
    .toHaveAttribute('aria-disabled', 'true')
  await expect.element(nameInput()).toHaveAttribute('readonly')
  await expect
    .element(dialog().getByRole('textbox').nth(1))
    .toHaveAttribute('readonly')

  await userEvent.keyboard('{Enter}')
  await userEvent.keyboard('{Escape}')
  cancel.element().dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await expect.element(dialog()).toBeVisible()
  await expect.poll(() => saves.length).toBe(1)

  release()
  await expect.element(dialog()).not.toBeInTheDocument()
  await expect.element(menuButton()).toHaveFocus()
  expect(saves).toHaveLength(1)
})

test('opened from "add a description", the description gets focus, and closing returns focus there', async () => {
  await mount(async () => null, null)
  const addDescription = page.getByRole('button', { name: '説明を追加' })
  await addDescription.click()
  await expect.element(nameInput()).toBeVisible()
  await expect
    .element(dialog().getByRole('textbox', { name: '説明' }))
    .toHaveFocus()
  await dialog().getByRole('button', { name: 'キャンセル' }).click()
  await expect.element(dialog()).not.toBeInTheDocument()
  await expect.element(addDescription).toHaveFocus()
})
