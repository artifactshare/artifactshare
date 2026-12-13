import { parseSubmission, report } from '@conform-to/react/future'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, data, Outlet, RouterProvider } from 'react-router'
import { afterEach, expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import {
  expectCentredBeside,
  expectReadAndStackedInOrder,
  waitForBrowserLayout,
} from '~/test/browser-layout'
import {
  expectKeptWithProblem,
  lostConnection,
  recordStatusBeside,
  throughClientAction,
} from '~/test/interrupted-submission'
import GeneralPage from './+components/general-page'
import { clientAction } from './_content/general'
import '~/app.css'

const REQUIRED = '表示名を入力してください。'
const TOO_LONG = '表示名は 100 文字以内にしてください。'
const SAVED = '保存しました'
const INTERRUPTED =
  '通信が途切れました。接続を確認して、もう一度お試しください。'

let root: Root | undefined
afterEach(async () => {
  root?.unmount()
  document.body.replaceChildren()
  await page.viewport(414, 896)
})

async function mount(respond: (form: FormData) => Promise<unknown>) {
  const posted: FormData[] = []
  const shell = {
    workspace: { name: 'Sample Inc' },
    currentUserIsAdmin: true,
    currentUserRole: 'owner',
  }
  const router = createMemoryRouter(
    [
      {
        element: <Outlet context={shell} />,
        children: [
          {
            path: '/settings/general',
            element: <GeneralPage loaderData={{ owner: null }} />,
            action: throughClientAction(clientAction, async ({ request }) => {
              const form = await request.formData()
              posted.push(form)
              return respond(form)
            }),
          },
        ],
      },
    ],
    { initialEntries: ['/settings/general'] },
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

const saved = () =>
  data({ ok: true, intent: 'update-workspace-name', code: 'ok' })
const nameInput = () => page.getByRole('textbox', { name: '表示名' })
const saveButton = () => page.getByRole('button', { name: '保存', exact: true })

test('a blank name is checked on the page and focus goes to the name with its message', async () => {
  const posted = await mount(async () => saved())
  await nameInput().fill('   ')
  await saveButton().click()
  await expect.element(nameInput()).toHaveFocus()
  await expect.element(nameInput()).toHaveAttribute('aria-invalid', 'true')
  await expect.element(nameInput()).toHaveAccessibleDescription(REQUIRED)
  expect(document.querySelectorAll('[role="alert"]')).toHaveLength(0)
  expect(posted).toHaveLength(0)

  await userEvent.keyboard('Sample')
  await expect.element(nameInput()).not.toHaveAttribute('aria-invalid')
  await expect.element(page.getByText(REQUIRED)).not.toBeInTheDocument()
})

test('on a phone, the message sits between the name and Save, in reading order and on screen', async () => {
  await page.viewport(390, 844)
  await mount(async () => saved())
  await nameInput().fill('')
  await saveButton().click()
  await expect.element(page.getByText(REQUIRED)).toBeVisible()
  await waitForBrowserLayout()
  expectReadAndStackedInOrder(
    nameInput().element(),
    page.getByText(REQUIRED).element(),
    saveButton().element(),
  )
})

test('on a wide screen, Save stays centred beside the name while the message appears under the name', async () => {
  await page.viewport(1280, 800)
  await mount(async () => saved())
  await nameInput().fill('')
  await waitForBrowserLayout()
  const before = saveButton().element().getBoundingClientRect()
  await saveButton().click()
  await expect.element(page.getByText(REQUIRED)).toBeVisible()
  await waitForBrowserLayout()
  const save = saveButton().element().getBoundingClientRect()
  expect(save.top).toBe(before.top)
  expectCentredBeside(nameInput().element(), saveButton().element())
  expectReadAndStackedInOrder(
    nameInput().element(),
    page.getByText(REQUIRED).element(),
  )
  expect(
    page.getByText(REQUIRED).element().getBoundingClientRect().right,
  ).toBeLessThanOrEqual(save.left)
})

test('a name the server refuses is marked on the name field, and changing it clears the mark', async () => {
  const posted = await mount(async (form) =>
    data(
      {
        intent: 'update-workspace-name',
        result: report<TKey[]>(parseSubmission(form), {
          error: {
            fieldErrors: { workspaceName: ['team.workspace.name.tooLong'] },
          },
        }),
      },
      { status: 400 },
    ),
  )
  await nameInput().fill('Sample Holdings')
  await saveButton().click()
  await expect.element(nameInput()).toHaveFocus()
  await expect.element(nameInput()).toHaveAttribute('aria-invalid', 'true')
  await expect.element(nameInput()).toHaveAccessibleDescription(TOO_LONG)
  expect(posted).toHaveLength(1)
  expect(posted[0]?.get('intent')).toBe('update-workspace-name')
  expect(posted[0]?.get('workspaceName')).toBe('Sample Holdings')

  await userEvent.keyboard('{Backspace}')
  await expect.element(nameInput()).not.toHaveAttribute('aria-invalid')
  await expect.element(page.getByText(TOO_LONG)).not.toBeInTheDocument()
})

test('after an answer comes back at once, the corrected name can be sent again', async () => {
  let answered = 0
  const posted = await mount(async (form) =>
    ++answered === 1
      ? data(
          {
            intent: 'update-workspace-name',
            result: report<TKey[]>(parseSubmission(form), {
              error: {
                fieldErrors: { workspaceName: ['team.workspace.name.tooLong'] },
              },
            }),
          },
          { status: 400 },
        )
      : saved(),
  )
  await nameInput().fill('Sample Holdings')
  await saveButton().click()
  await expect.element(nameInput()).toHaveAccessibleDescription(TOO_LONG)
  await nameInput().fill('Sample')
  await saveButton().click()
  await expect.element(page.getByText(SAVED)).toBeVisible()
  expect(posted.map((form) => form.get('workspaceName'))).toEqual([
    'Sample Holdings',
    'Sample',
  ])
})

test('when the connection drops while saving, the typed name stays and the problem sits by Save', async () => {
  let answered = 0
  const posted = await mount(async () =>
    ++answered === 1 ? lostConnection() : saved(),
  )
  await nameInput().fill('Sample Holdings')
  await saveButton().click()
  await expectKeptWithProblem({
    field: nameInput(),
    value: 'Sample Holdings',
    submit: saveButton(),
    message: INTERRUPTED,
  })

  await saveButton().click()
  await expect.element(page.getByText(SAVED, { exact: true })).toBeVisible()
  expect(posted.map((form) => form.get('workspaceName'))).toEqual([
    'Sample Holdings',
    'Sample Holdings',
  ])
})

test('after a retry saves, the status beside Save does not repeat the dropped-connection message', async () => {
  let answered = 0
  await mount(async () => (++answered === 1 ? lostConnection() : saved()))
  const { heard, region } = recordStatusBeside(saveButton())
  await nameInput().fill('Sample Holdings')
  await saveButton().click()
  await expect.element(saveButton()).toHaveAccessibleDescription(INTERRUPTED)
  await expect.poll(() => region.textContent).toBe(INTERRUPTED)

  await saveButton().click()
  await expect.element(page.getByText(SAVED, { exact: true })).toBeVisible()
  await expect.poll(() => region.textContent).toBe('')
  await expect
    .element(saveButton())
    .not.toHaveAccessibleDescription(INTERRUPTED)
  const retried = heard.lastIndexOf('保存しています…')
  expect(retried).toBeGreaterThan(heard.indexOf(INTERRUPTED))
  expect(heard.slice(retried + 1)).toEqual([''])
})

test('while saving, the button keeps focus and names the wait, and one request goes out', async () => {
  let release: () => void = () => {}
  const posted = await mount(async () => {
    await new Promise<void>((resolve) => (release = resolve))
    return saved()
  })
  await nameInput().fill('Sample Holdings')
  await saveButton().click()
  const pending = page.getByRole('button', { name: '保存しています…' })
  await expect.element(pending).toHaveFocus()
  await expect.element(pending).toHaveAccessibleName('保存しています…')
  await expect.element(pending).toHaveAttribute('aria-disabled', 'true')
  await expect.element(nameInput()).toHaveAttribute('readonly')
  await userEvent.keyboard('{Enter}')
  pending.element().dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await expect.poll(() => posted.length).toBe(1)

  release()
  await expect.element(page.getByText(SAVED, { exact: true })).toBeVisible()
  await expect.element(saveButton()).toHaveFocus()
  await expect.element(saveButton()).toHaveAccessibleName('保存')
  await expect.element(nameInput()).not.toHaveAttribute('readonly')
  expect(posted).toHaveLength(1)
})

test('the saved notice goes away once the name is edited again', async () => {
  await mount(async () => saved())
  await nameInput().fill('Sample Holdings')
  await saveButton().click()
  await expect.element(page.getByText(SAVED, { exact: true })).toBeVisible()

  await nameInput().click()
  await userEvent.keyboard('!')
  await expect
    .element(page.getByText(SAVED, { exact: true }))
    .not.toBeInTheDocument()
})
