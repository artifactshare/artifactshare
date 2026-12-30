import { parseSubmission } from '@conform-to/react/future'
import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  createMemoryRouter,
  data,
  RouterProvider,
  useLoaderData,
} from 'react-router'
import { afterEach, expect, test } from 'vitest'
import { page, userEvent } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import { SKILL_SHOWCASE_URLS } from '~/routes/_protected/+lib/skill-starters'
import { refusedSkill } from '~/lib/default-skill-form'
import {
  expectCentredBeside,
  expectReadAndStackedInOrder,
  waitForBrowserLayout,
} from '~/test/browser-layout'
import {
  expectKeptWithProblem,
  lostConnection,
  throughClientAction,
} from '~/test/interrupted-submission'
import MySkillPage, {
  type MySkillLoaderData,
} from './+components/my-skill-page'
import { clientAction } from './_content/skills'
import '~/app.css'

const NOT_FOUND = 'このスキルは開けなくなりました。別のスキルを選んでください。'
const SAVED = '保存しました'
const INTERRUPTED =
  '通信が途切れました。接続を確認して、もう一度お試しください。'
const HELP =
  'なしにすると、ワークスペースにも既定がないため、AI はスキルを使わずにファイルを作ります。'

let root: Root | undefined
afterEach(async () => {
  root?.unmount()
  document.body.replaceChildren()
  await page.viewport(414, 896)
})

function Page() {
  return <MySkillPage loaderData={useLoaderData<MySkillLoaderData>()} />
}

async function mount(
  respond: (form: FormData, available: Map<string, string>) => Promise<unknown>,
  officials: MySkillLoaderData['officials'] = [],
) {
  const posted: FormData[] = []
  const available = new Map([
    ['s1', '議事録'],
    ['s2', '提案書'],
  ])
  const router = createMemoryRouter(
    [
      {
        path: '/settings/skills',
        Component: Page,
        loader: (): MySkillLoaderData => ({
          choices: [...available].map(([id, title]) => ({
            id,
            name: id,
            title,
          })),
          officials,
          selected: 'none',
          workspace: null,
          destinations: [],
        }),
        action: throughClientAction(clientAction, async ({ request }) => {
          const form = await request.formData()
          posted.push(form)
          return respond(form, available)
        }),
      },
    ],
    { initialEntries: ['/settings/skills'] },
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

const saved = () =>
  data({ ok: true, intent: 'set-my-default-skill', code: 'saved' })
const refused = async (form: FormData, available: Map<string, string>) => {
  available.delete(String(form.get('skillId')))
  return data(
    {
      intent: 'set-my-default-skill',
      result: refusedSkill(
        parseSubmission(form),
        'skillId',
        'settings.skills.notFound',
      ),
    },
    { status: 400 },
  )
}
type Respond = Parameters<typeof mount>[0]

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

const pendingButton = () =>
  page.getByRole('button', { name: '保存しています…' })
const picker = () => page.getByRole('combobox', { name: '自分の既定のスキル' })
const saveButton = () => page.getByRole('button', { name: '保存', exact: true })

async function choose(title: string) {
  await picker().click()
  await page.getByRole('option', { name: title }).click()
}

test('an official skill is offered under its own heading and saved by its official id', async () => {
  const posted = await mount(
    async () => saved(),
    [
      {
        value: 'carbon',
        title: 'skills.starter.carbon.title',
        description: 'skills.starter.carbon.body',
        canChoose: true,
        added: false,
      },
    ],
  )
  await picker().click()
  await expect
    .element(page.getByRole('group', { name: '公式スキル' }))
    .toBeVisible()
  await page.getByRole('option', { name: 'Carbon Design System' }).click()
  await saveButton().click()
  await expect
    .element(picker())
    .toMatchTextContent(/^Carbon Design System\s*公式$/u)
  await expect.poll(() => posted.length).toBe(1)
  expect(posted[0]?.get('skillId')).toBe('carbon')
})

test('an official skill card shows its example and makes the skill the default in one press', async () => {
  const posted = await mount(
    async () => saved(),
    [
      {
        value: 'carbon',
        title: 'skills.starter.carbon.title',
        description: 'skills.starter.carbon.body',
        canChoose: true,
        added: false,
      },
    ],
  )
  const cards = page.getByRole('region', { name: '公式スキル' })
  await expect
    .element(
      cards.getByRole('link', {
        name: '「Carbon Design System」の作例を新しいタブで開く',
      }),
    )
    .toHaveAttribute('href', SKILL_SHOWCASE_URLS.carbon.ja)
  await cards
    .getByRole('button', { name: '「Carbon Design System」を既定にする' })
    .click()
  await expect.poll(() => posted.length).toBe(1)
  expect(posted[0]?.get('skillId')).toBe('carbon')
  await expect
    .element(picker())
    .toMatchTextContent(/^Carbon Design System\s*公式$/u)
})

test('while an official skill is added, its card says so, and a failure says what to do next', async () => {
  const server = held(async (form) =>
    data(
      {
        intent: 'set-my-default-skill',
        result: refusedSkill(
          parseSubmission(form),
          'skillId',
          'settings.mySkill.error.officialFailed',
        ),
      },
      { status: 400 },
    ),
  )
  await mount(server.respond, [
    {
      value: 'carbon',
      title: 'skills.starter.carbon.title',
      description: 'skills.starter.carbon.body',
      canChoose: true,
      added: false,
    },
  ])
  const cards = page.getByRole('region', { name: '公式スキル' })
  const carbonButton = cards.getByRole('button', {
    name: '「Carbon Design System」を既定にする',
  })
  await carbonButton.click()
  await expect.element(carbonButton).toHaveAttribute('aria-busy', 'true')
  await expect.element(carbonButton).toHaveAttribute('aria-disabled', 'true')
  await expect.element(cards.getByText('追加しています…')).toBeVisible()
  await server.release()
  await expect
    .element(
      page.getByText(
        '公式スキルを追加できませんでした。時間をおいてもう一度お試しください。',
      ),
    )
    .toBeVisible()
  await expect.element(carbonButton).not.toHaveAttribute('aria-busy')
  await expect.element(cards.getByText('追加しています…')).not.toBeVisible()
})

test('where the workspace cannot add skills, an official card says why in place of the button', async () => {
  await mount(
    async () => saved(),
    [
      {
        value: 'carbon',
        title: 'skills.starter.carbon.title',
        description: 'skills.starter.carbon.body',
        canChoose: false,
        added: false,
      },
    ],
  )
  const cards = page.getByRole('region', { name: '公式スキル' })
  await expect
    .element(
      cards.getByText(
        'このワークスペースではスキルを追加できないため、公式スキルを既定にできません。',
      ),
    )
    .toBeVisible()
  expect(cards.getByRole('button').elements()).toHaveLength(0)
})

test('a skill the server can no longer open is marked on the picker, leaves the list, and choosing another clears the mark', async () => {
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
    .toHaveAccessibleDescription(new RegExp(`^${NOT_FOUND}`))
  await expect.element(picker()).toHaveTextContent('スキルを選択')
  expect(posted).toHaveLength(1)
  expect(posted[0]?.get('skillId')).toBe('s1')

  await picker().click()
  await expect
    .element(page.getByRole('option', { name: '提案書' }))
    .toBeVisible()
  expect(document.querySelectorAll('[role="option"]')).toHaveLength(2)
  await page.getByRole('option', { name: '提案書' }).click()
  await expect.element(picker()).not.toHaveAttribute('aria-invalid')
  await expect.element(page.getByText(NOT_FOUND)).not.toBeInTheDocument()
})

test('on a phone, the message and the help sit between the picker and Save, in reading order and on screen', async () => {
  await page.viewport(390, 844)
  await mount(refused)
  await choose('議事録')
  await saveButton().click()
  await expect.element(page.getByText(NOT_FOUND)).toBeVisible()
  await waitForBrowserLayout()
  expectReadAndStackedInOrder(
    picker().element(),
    page.getByText(NOT_FOUND).element(),
    page.getByText(HELP).element(),
    saveButton().element(),
  )
})

test('on a wide screen, Save stays centred beside the picker while the message and the help sit under the picker', async () => {
  await page.viewport(1280, 800)
  await mount(refused)
  await choose('議事録')
  await waitForBrowserLayout()
  const before = saveButton().element().getBoundingClientRect()
  await saveButton().click()
  await expect.element(page.getByText(NOT_FOUND)).toBeVisible()
  await waitForBrowserLayout()
  const save = saveButton().element().getBoundingClientRect()
  expect(save.top).toBe(before.top)
  expectCentredBeside(picker().element(), saveButton().element())
  expectReadAndStackedInOrder(
    picker().element(),
    page.getByText(NOT_FOUND).element(),
    page.getByText(HELP).element(),
  )
  expect(
    page.getByText(HELP).element().getBoundingClientRect().right,
  ).toBeLessThanOrEqual(save.left)
})

test('on a wide screen, the saved notice sits centred beside Save', async () => {
  await page.viewport(1280, 800)
  await mount(async () => saved())
  await choose('提案書')
  await saveButton().click()
  await expect.element(page.getByText(SAVED, { exact: true })).toBeVisible()
  await waitForBrowserLayout()
  expectCentredBeside(
    saveButton().element(),
    page.getByText(SAVED, { exact: true }).element(),
  )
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
    .toHaveAccessibleDescription(new RegExp(`^${NOT_FOUND}`))
  expect(posted).toHaveLength(1)
})

test('when the connection drops while saving, the chosen skill stays and the problem sits by Save', async () => {
  const posted = await mount(lostConnection)
  await choose('提案書')
  await saveButton().click()
  await expectKeptWithProblem({
    field: picker(),
    value: '提案書',
    submit: saveButton(),
    message: INTERRUPTED,
  })
  expect(posted).toHaveLength(1)
})

test('while saving, the button keeps focus and names the wait, and one request goes out', async () => {
  const server = held(async () => saved())
  const posted = await mount(server.respond)
  await choose('提案書')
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
  expect(posted[0]?.get('skillId')).toBe('s2')
})

test('while saving, the picker looks unavailable and does not open, and opens again once the save is done', async () => {
  const server = held(async () => saved())
  await mount(server.respond)
  await choose('提案書')
  await saveButton().click()
  await expect.element(pendingButton()).toBeVisible()
  await expect.element(picker()).toHaveAttribute('aria-disabled', 'true')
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

test('the saved notice goes away once another skill is chosen', async () => {
  await mount(async () => saved())
  await choose('提案書')
  await saveButton().click()
  await expect.element(page.getByText(SAVED, { exact: true })).toBeVisible()

  await choose('議事録')
  await expect
    .element(page.getByText(SAVED, { exact: true }))
    .not.toBeInTheDocument()
})
