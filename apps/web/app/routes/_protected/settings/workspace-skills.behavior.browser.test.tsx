import { parseSubmission } from '@conform-to/react/future'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  createMemoryRouter,
  data,
  Outlet,
  RouterProvider,
  useLoaderData,
} from 'react-router'
import { afterEach, expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import { refusedSkill } from '~/lib/default-skill-form'
import {
  expectKeptWithProblem,
  lostConnection,
  throughClientAction,
} from '~/test/interrupted-submission'
import WorkspaceSkillsPage, {
  type WorkspaceSkillsLoaderData,
} from './+components/workspace-skills-page'
import { clientAction } from './_content/workspace-skills'
import '~/app.css'

const NOT_SHARED =
  '選んだスキルは共有範囲が「社内全員」ではないため、既定にできません。別のスキルを選んでください。'
const FORBIDDEN = 'スキルの設定を変更できるのはオーナーと管理者だけです。'
const SAVED = '保存しました'
const INTERRUPTED =
  '通信が途切れました。接続を確認して、もう一度お試しください。'

type Respond = (
  form: FormData,
  available: Map<string, string>,
) => Promise<unknown>

let root: Root | undefined
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

function Page() {
  return (
    <WorkspaceSkillsPage
      loaderData={useLoaderData<WorkspaceSkillsLoaderData>()}
    />
  )
}

async function mount(respond: Respond) {
  const posted: FormData[] = []
  const available = new Map([
    ['s1', '議事録'],
    ['s2', '提案書'],
  ])
  const shell = { currentUserIsAdmin: true }
  const router = createMemoryRouter(
    [
      {
        element: <Outlet context={shell} />,
        children: [
          {
            path: '/settings/workspace-skills',
            Component: Page,
            loader: (): WorkspaceSkillsLoaderData => ({
              choices: [...available].map(([id, title]) => ({
                id,
                title,
                description: '',
              })),
              defaultSkillId: null,
              followSources: true,
              fallbackCount: 2,
            }),
            action: throughClientAction(clientAction, async ({ request }) => {
              const form = await request.formData()
              posted.push(form)
              return respond(form, available)
            }),
          },
        ],
      },
    ],
    { initialEntries: ['/settings/workspace-skills'] },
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
  await expect.element(picker()).toBeVisible()
  return posted
}

function held(respond: Respond) {
  let release: () => void = () => {}
  let arrive: () => void = () => {}
  const arrived = new Promise<void>((resolve) => (arrive = resolve))
  const waiting: Respond = async (form, available) => {
    await new Promise<void>((resolve) => {
      release = resolve
      arrive()
    })
    return respond(form, available)
  }
  return {
    respond: waiting,
    release: async () => {
      await arrived
      release()
    },
  }
}

const saved = async () =>
  data({ ok: true, intent: 'update-skill-settings', code: 'skills-saved' })
const refused: Respond = async (form, available) => {
  available.delete(String(form.get('defaultSkillId')))
  return data(
    {
      intent: 'update-skill-settings',
      result: refusedSkill(
        parseSubmission(form),
        'defaultSkillId',
        'settings.skills.notShared',
      ),
    },
    { status: 400 },
  )
}
const picker = () =>
  page.getByRole('combobox', { name: 'ワークスペースの既定のスキル' })
const saveButton = () => page.getByRole('button', { name: '保存', exact: true })
const pendingButton = () =>
  page.getByRole('button', { name: '保存しています…' })
const pinRadio = () =>
  page.getByRole('radio', {
    name: '取り込まずに今の版に固定し、更新するかは AI が会話の中で確かめる',
  })

async function choose(title: string) {
  await picker().click()
  await page.getByRole('option', { name: title }).click()
}

test('a default the server refuses is marked on the picker, leaves the list, and choosing another clears the mark', async () => {
  const server = held(refused)
  const posted = await mount(server.respond)
  await choose('議事録')
  await saveButton().click()
  await expect.element(pendingButton()).toHaveFocus()
  await server.release()
  await expect.element(picker()).toHaveFocus()
  await expect.element(picker()).toHaveAttribute('aria-invalid', 'true')
  await expect
    .element(picker())
    .toHaveAccessibleDescription(new RegExp(`^${NOT_SHARED}`))
  await expect.element(picker()).toHaveTextContent('スキルを選択')
  expect(posted).toHaveLength(1)
  expect(posted[0]?.get('defaultSkillId')).toBe('s1')
  expect(posted[0]?.get('followSources')).toBe('on')

  await picker().click()
  await expect
    .element(page.getByRole('option', { name: '提案書' }))
    .toBeVisible()
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(2)
  await page.getByRole('option', { name: '提案書' }).click()
  await expect.element(picker()).not.toHaveAttribute('aria-invalid')
  await expect.element(page.getByText(NOT_SHARED)).not.toBeInTheDocument()
})

test('after the choice is cleared, saving again without a choice sends nothing and keeps focus on the picker', async () => {
  const posted = await mount(refused)
  await choose('議事録')
  await saveButton().click()
  await expect.element(picker()).toHaveAttribute('aria-invalid', 'true')

  await saveButton().click()
  await expect.element(picker()).toHaveFocus()
  await expect
    .element(picker())
    .toHaveAccessibleDescription(new RegExp(`^${NOT_SHARED}`))
  expect(posted).toHaveLength(1)
})

test('a refusal for permission stays a message for the whole form', async () => {
  await mount(async () =>
    data(
      { ok: false, intent: 'update-skill-settings', code: 'forbidden' },
      { status: 403 },
    ),
  )
  await saveButton().click()
  await expect.element(page.getByText(FORBIDDEN)).toBeVisible()
  await expect.element(picker()).not.toHaveAttribute('aria-invalid')
})

test('when the connection drops while saving, the chosen default and update setting stay and the problem sits by Save', async () => {
  const posted = await mount(lostConnection)
  await choose('提案書')
  await pinRadio().click()
  await saveButton().click()
  await expectKeptWithProblem({
    field: picker(),
    value: '提案書',
    submit: saveButton(),
    message: INTERRUPTED,
  })
  await expect.element(pinRadio()).toBeChecked()
  expect(posted).toHaveLength(1)
})

test('while saving, the button keeps focus and names the wait, and one request goes out', async () => {
  const server = held(saved)
  const posted = await mount(server.respond)
  await choose('提案書')
  await pinRadio().click()
  await saveButton().click()
  await expect.element(pendingButton()).toHaveFocus()
  await expect.element(pendingButton()).toHaveAttribute('aria-disabled', 'true')
  await userEvent.keyboard('{Enter}')
  pendingButton()
    .element()
    .dispatchEvent(new MouseEvent('click', { bubbles: true }))
  await expect.poll(() => posted.length).toBe(1)

  await server.release()
  await expect.element(page.getByText(SAVED, { exact: true })).toBeVisible()
  await expect.element(saveButton()).toHaveFocus()
  expect(posted).toHaveLength(1)
  expect(posted[0]?.get('defaultSkillId')).toBe('s2')
  expect(posted[0]?.get('followSources')).toBe('off')
})

test('while saving, the picker looks unavailable like the radios and does not open, and opens again once the save is done', async () => {
  const server = held(saved)
  await mount(server.respond)
  await choose('提案書')
  await saveButton().click()
  await expect.element(pendingButton()).toBeVisible()
  await expect.element(picker()).toHaveAttribute('aria-disabled', 'true')
  await expect.element(pinRadio()).toBeDisabled()
  expect(getComputedStyle(picker().element()).opacity).toBe(
    getComputedStyle(pinRadio().element()).opacity,
  )
  await picker().click({ force: true })
  await userEvent.keyboard('{ArrowDown}')
  await expect.element(picker()).toHaveFocus()
  await expect.element(picker()).toHaveAttribute('aria-expanded', 'false')
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(0)

  await server.release()
  await expect.element(page.getByText(SAVED, { exact: true })).toBeVisible()
  await expect.element(picker()).not.toHaveAttribute('aria-disabled')
  await picker().click()
  await expect
    .element(page.getByRole('option', { name: '議事録' }))
    .toBeVisible()
})

test('the saved notice goes away once the update setting changes', async () => {
  await mount(saved)
  await choose('提案書')
  await saveButton().click()
  await expect.element(page.getByText(SAVED, { exact: true })).toBeVisible()

  await pinRadio().click()
  await expect
    .element(page.getByText(SAVED, { exact: true }))
    .not.toBeInTheDocument()
})
