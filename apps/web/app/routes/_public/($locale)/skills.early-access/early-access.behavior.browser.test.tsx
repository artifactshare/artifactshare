import { parseSubmission, report } from '@conform-to/react/future'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  createMemoryRouter,
  data,
  RouterProvider,
  useActionData,
} from 'react-router'
import { afterEach, expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import {
  EarlyAccessPage,
  type EarlyAccessActionResult,
} from './+components/early-access-page'
import type { EarlyAccessPageModel } from './+page-model.server'
import { clientAction } from './index'
import {
  expectKeptWithProblem,
  lostConnection,
  throughClientAction,
} from '~/test/interrupted-submission'
import '~/app.css'

const PATH = '/ja/skills/early-access'

const model: EarlyAccessPageModel = {
  kind: 'applicant',
  email: 'owner@example.com',
  statuses: [],
  switchAccountHref: '/sign-in',
  form: {
    options: [
      {
        id: 'ws1',
        name: 'Sample Inc',
        plan: 'Team',
        memberCount: 3,
        blocked: null,
      },
      {
        id: 'ws2',
        name: 'Design Studio',
        plan: 'Plus',
        memberCount: 1,
        blocked: null,
      },
    ],
    selectedWorkspaceId: 'ws1',
    editing: null,
  },
}

function Page({ shown }: { shown: EarlyAccessPageModel }) {
  const result = useActionData<EarlyAccessActionResult>()
  return <EarlyAccessPage model={shown} notice={null} result={result ?? null} />
}

let root: Root | undefined
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

async function mount(
  respond: (form: FormData) => Promise<unknown>,
  shown: EarlyAccessPageModel = model,
) {
  const posted: FormData[] = []
  const router = createMemoryRouter(
    [
      {
        path: PATH,
        element: <Page shown={shown} />,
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

const submitButton = () => page.getByRole('button', { name: /で申し込む$/ })
const REQUIRED = '1 つ以上選んでください。'
const useCases = () =>
  page.getByRole('group', { name: /どんな資料に使いますか/ })
const aiTools = () => page.getByRole('group', { name: /資料を作る AI/ })

test('an empty application is checked in the page and focus goes to the first missing answer', async () => {
  const posted = await mount(async () => null)
  await submitButton().click()
  const first = page.getByRole('checkbox', { name: '技術文書・振り返り' })
  await expect.element(first).toHaveFocus()
  await expect.element(first).toHaveAccessibleDescription(REQUIRED)
  for (const group of [useCases(), aiTools()])
    for (const box of group.getByRole('checkbox').all()) {
      await expect.element(box).toHaveAttribute('aria-invalid', 'true')
      await expect.element(box).toHaveAccessibleDescription(REQUIRED)
    }
  expect(document.querySelectorAll('[role="alert"]')).toHaveLength(0)
  expect(posted).toHaveLength(0)

  await page.getByRole('checkbox', { name: '議事録' }).click()
  await expect.element(first).not.toHaveAttribute('aria-invalid')
  await expect.element(first).not.toHaveAccessibleDescription(REQUIRED)
  await expect
    .element(aiTools().getByRole('checkbox').first())
    .toHaveAccessibleDescription(REQUIRED)
})

test('moving through the form without answering shows no errors until a group is changed', async () => {
  await mount(async () => null, {
    ...model,
    form: model.form && { ...model.form, selectedWorkspaceId: null },
  })
  const workspace = page.getByRole('combobox', { name: /ワークスペース/ })
  await workspace.click()
  await expect.element(page.getByRole('listbox')).toBeVisible()
  await userEvent.keyboard('{Escape}')
  await expect.element(page.getByRole('listbox')).not.toBeInTheDocument()
  await expect.element(workspace).toHaveFocus()
  const note = page.getByRole('textbox', { name: /作りたいスキル/ })
  for (let i = 0; i < 20 && document.activeElement !== note.element(); i++)
    await userEvent.tab()
  await expect.element(note).toHaveFocus()
  expect(document.querySelectorAll('[aria-invalid]')).toHaveLength(0)
  await expect
    .element(page.getByText('ワークスペースを選んでください。'))
    .not.toBeInTheDocument()
  await expect.element(page.getByText(REQUIRED)).not.toBeInTheDocument()

  const last = useCases().getByRole('checkbox').last()
  await last.click()
  await last.click()
  await userEvent.tab()
  await expect.element(last).toHaveAccessibleDescription(REQUIRED)
  await expect
    .element(aiTools().getByRole('checkbox').first())
    .not.toHaveAttribute('aria-invalid')
})

test('the chosen workspace names the button and goes out once with the answers', async () => {
  let release: () => void = () => {}
  const posted = await mount(
    () => new Promise((resolve) => (release = () => resolve(null))),
  )
  await page.getByRole('combobox', { name: /ワークスペース/ }).click()
  await page.getByRole('option', { name: /Design Studio/ }).click()
  await expect
    .element(page.getByRole('button', { name: 'Design Studioで申し込む' }))
    .toBeVisible()
  await page.getByRole('checkbox', { name: '提案書・営業資料' }).click()
  await page.getByRole('checkbox', { name: '技術文書・振り返り' }).click()
  await page.getByRole('checkbox', { name: 'Grok Build（旧 Cursor）' }).click()
  await page.getByRole('textbox', { name: /作りたいスキル/ }).fill('😀 ok')
  await expect.element(page.getByText('4 / 500')).toBeVisible()
  await submitButton().click()
  const pending = page.getByRole('button', { name: '申し込んでいます…' })
  await expect.element(pending).toHaveAttribute('aria-disabled', 'true')
  await expect.element(pending).toHaveFocus()
  await expect
    .element(page.getByRole('status'))
    .toHaveTextContent('申し込んでいます…')
  expect(pending.element().closest('form')?.getAttribute('aria-busy')).toBe(
    'true',
  )
  await userEvent.keyboard('{Enter}')
  await expect.poll(() => posted.length).toBe(1)
  release()
  await expect.element(submitButton()).toHaveFocus()
  await expect.element(submitButton()).not.toHaveAttribute('aria-disabled')
  expect(posted).toHaveLength(1)
  const [form] = posted
  expect(form?.get('workspaceId')).toBe('ws2')
  expect(form?.getAll('useCases').toSorted()).toEqual([
    'proposals',
    'tech-docs',
  ])
  expect(form?.getAll('aiTools')).toEqual(['cursor'])
  expect(form?.get('note')).toBe('😀 ok')
})

test('when the connection drops while applying, the answers stay and the problem says the application may have been sent', async () => {
  const posted = await mount(lostConnection)
  const minutes = page.getByRole('checkbox', { name: '議事録' })
  await minutes.click()
  await page.getByRole('checkbox', { name: 'Claude', exact: true }).click()
  const note = page.getByRole('textbox', { name: /作りたいスキル/ })
  await note.fill('週次の議事録')
  await submitButton().click()
  await expectKeptWithProblem({
    field: note,
    value: '週次の議事録',
    submit: submitButton(),
    message:
      '通信が途切れたため、申し込みが届いている可能性があります。もう一度送信する前に、このページを別のタブで開いて確かめてください。',
  })
  await expect.element(minutes).toBeChecked()
  expect(document.querySelectorAll('[aria-invalid]')).toHaveLength(0)
  expect(document.querySelectorAll('[role="alert"]')).toHaveLength(0)
  expect(posted).toHaveLength(1)
})

test('when the connection drops while withdrawing, the dialog says it may be withdrawn, and a retry the server turns down says so in its own words', async () => {
  let answered = 0
  const posted = await mount(
    async () =>
      ++answered === 1
        ? lostConnection()
        : data(
            { error: 'withdraw-failed', requestId: 'request-1' },
            { status: 409 },
          ),
    {
      ...model,
      statuses: [
        {
          kind: 'pending',
          requestId: 'request-1',
          editHref: `${PATH}?edit=request-1`,
          workspaceId: 'ws1',
          workspaceName: 'Sample Inc',
          submittedAt: '12/13 10:00',
        },
      ],
      form: null,
    },
  )
  const dialog = page.getByRole('alertdialog')
  const confirm = dialog.getByRole('button', {
    name: '取り下げる',
    exact: true,
  })
  await page.getByRole('button', { name: '申し込みを取り下げる…' }).click()
  await confirm.click()
  const alert = dialog.getByRole('alert')
  await expect
    .element(alert)
    .toHaveTextContent(
      '通信が途切れたため、申し込みが取り下げられている可能性があります。確実に取り下げるには、もう一度取り下げてください。',
    )
  await expect.element(alert).toHaveFocus()

  await confirm.click()
  await expect
    .element(alert)
    .toHaveTextContent(
      '申し込みを取り下げられませんでした。審査が終わっている可能性があります。',
    )
  await expect.element(alert).toHaveFocus()
  expect(document.body.textContent).not.toContain('申し込めませんでした')
  expect(posted.map((form) => form.get('intent'))).toEqual([
    'withdraw',
    'withdraw',
  ])
})

test('a refused application keeps its message while the person tries again', async () => {
  let release: () => void = () => {}
  const posted = await mount(async () => {
    if (posted.length > 1)
      await new Promise<void>((resolve) => (release = resolve))
    return data({ error: 'rate-limited', at: '12/14 11:00' }, { status: 429 })
  })
  await page.getByRole('checkbox', { name: '議事録' }).click()
  await page.getByRole('checkbox', { name: 'Claude', exact: true }).click()
  await submitButton().click()
  const alert = page.getByRole('alert')
  await expect.element(alert).toMatchTextContent(/12\/14 11:00/)
  await expect.element(alert).toHaveFocus()
  const idleWidth = submitButton().element().getBoundingClientRect().width

  await submitButton().click()
  const pending = page.getByRole('button', { name: '申し込んでいます…' })
  await expect.element(pending).toHaveAttribute('aria-disabled', 'true')
  await expect.element(alert).toBeVisible()
  expect(pending.element().getBoundingClientRect().width).toBe(idleWidth)
  await expect.poll(() => posted.length).toBe(2)
  release()
  await expect.element(submitButton()).not.toHaveAttribute('aria-disabled')
  await expect.element(alert).toHaveFocus()
})

test('choices the server turns down are marked on their field, with no page message', async () => {
  const posted = await mount(async (form) =>
    data(
      {
        error: 'invalid',
        result: report(parseSubmission(form), {
          error: {
            formErrors: [],
            fieldErrors: { aiTools: ['skillsEarlyAccess.error.invalid'] },
          },
        }),
      },
      { status: 400 },
    ),
  )
  await page.getByRole('checkbox', { name: '議事録' }).click()
  await page.getByRole('checkbox', { name: 'Grok Build（旧 Cursor）' }).click()
  await submitButton().click()
  const first = aiTools().getByRole('checkbox').first()
  await expect.element(first).toHaveFocus()
  await expect
    .element(first)
    .toHaveAccessibleDescription(
      '選べない項目が含まれています。選び直してください。',
    )
  await expect.element(first).toHaveAttribute('aria-invalid', 'true')
  expect(document.querySelectorAll('[role="alert"]')).toHaveLength(0)
  expect(posted).toHaveLength(1)

  await page.getByRole('checkbox', { name: 'Grok Build（旧 Cursor）' }).click()
  await page.getByRole('checkbox', { name: 'Claude', exact: true }).click()
  await expect.element(first).not.toHaveAttribute('aria-invalid')
})
