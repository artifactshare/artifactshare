import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  createMemoryRouter,
  data,
  RouterProvider,
  useLoaderData,
} from 'react-router'
import { afterEach, expect, test } from 'vitest'
import { page } from 'vitest/browser'
import { Toaster } from '~/components/ui/sonner'
import { TooltipProvider } from '~/components/ui/tooltip'
import { LocaleProvider } from '~/hooks/use-t'
import { SKILL_STARTERS } from '~/lib/skill-starters'
import type { OfficialSkill } from '~/services/skill/skill-official.server'
import {
  lostConnection,
  throughClientAction,
} from '~/test/interrupted-submission'
import type { SkillsPageData } from './+lib/skills.server'
import type { Route } from './+types/skills'
import SkillsPage, { clientAction } from './skills'
import '~/app.css'

const INTERRUPTED =
  '通信が途切れました。接続を確認して、もう一度お試しください。'
const FAILED =
  '公式スキルを追加できませんでした。時間をおいてもう一度お試しください。'

let root: Root | undefined
afterEach(() => {
  root?.unmount()
  root = undefined
  document.body.replaceChildren()
})

function Page() {
  const loaderData = useLoaderData<SkillsPageData>()
  return <SkillsPage {...({ loaderData } as Route.ComponentProps)} />
}

type Respond = (form: FormData, officials: OfficialSkill[]) => Promise<unknown>

async function mount(respond: Respond, canAdd = true) {
  const officials: OfficialSkill[] = SKILL_STARTERS.map((starter) => ({
    starter: starter.id,
    instance: null,
    myDefault: false,
  }))
  const posted: FormData[] = []
  const router = createMemoryRouter(
    [
      {
        path: '/skills',
        Component: Page,
        loader: (): SkillsPageData => ({
          catalog: {
            skills: [],
            chain: {
              project: null,
              user: null,
              workspace: null,
              effective: null,
            },
          },
          officials: officials.map((official) => ({ ...official })),
          canAdd,
        }),
        action: throughClientAction(clientAction, async ({ request }) => {
          const form = await request.formData()
          posted.push(form)
          return respond(form, officials)
        }),
      },
    ],
    { initialEntries: ['/skills'] },
  )
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () =>
    root?.render(
      <LocaleProvider locale="ja">
        <TooltipProvider>
          <RouterProvider router={router} />
          <Toaster />
        </TooltipProvider>
      </LocaleProvider>,
    ),
  )
  await expect
    .element(page.getByRole('heading', { name: '公式スキル' }))
    .toBeVisible()
  return posted
}

const row = (title: string) =>
  page.getByRole('listitem').filter({ hasText: title })
const useButton = (title: string) =>
  page.getByRole('button', { name: `「${title}」を使う` })

test('using an official skill shows that it is working, then confirms it and marks it as the member’s default', async () => {
  let release: () => void = () => {}
  let arrive: () => void = () => {}
  const arrived = new Promise<void>((resolve) => (arrive = resolve))
  const posted = await mount(async (form, officials) => {
    await new Promise<void>((resolve) => {
      release = resolve
      arrive()
    })
    const used = officials.find(
      (official) => official.starter === form.get('starter'),
    )!
    used.instance = { id: 's1', name: 'fluent', title: 'fluent' }
    used.myDefault = true
    return data({
      ok: true,
      intent: 'use-official-skill',
      code: 'used',
      created: true,
    })
  })

  await useButton('Fluent 2 Design System').click()
  const pending = row('Fluent 2 Design System').getByRole('button', {
    name: '設定しています…',
  })
  await expect.element(pending).toBeDisabled()
  await arrived
  expect(posted.map((form) => Object.fromEntries(form))).toEqual([
    { intent: 'use-official-skill', starter: 'fluent' },
  ])
  release()

  await expect
    .element(page.getByText('「Fluent 2 Design System」を自分の既定にしました'))
    .toBeVisible()
  const fluent = row('Fluent 2 Design System')
  await expect.element(fluent.getByText('あなたの既定')).toBeVisible()
  await expect.element(fluent.getByRole('button')).not.toBeInTheDocument()
  await expect
    .element(fluent.getByRole('link', { name: 'fluent', exact: true }))
    .toHaveAttribute('href', '/skills/s1')
  await expect.element(useButton('Carbon Design System')).toBeEnabled()
})

test('a failed or interrupted use says why under the skill and leaves the button to try again', async () => {
  const answers = [
    () =>
      Promise.resolve(
        data(
          { ok: false, intent: 'use-official-skill', code: 'official-failed' },
          { status: 409 },
        ),
      ),
    lostConnection,
  ]
  await mount(() => answers.shift()!())
  const carbon = row('Carbon Design System')

  await useButton('Carbon Design System').click()
  await expect.element(carbon.getByRole('alert')).toHaveTextContent(FAILED)
  await expect.element(useButton('Carbon Design System')).toBeEnabled()

  await useButton('Carbon Design System').click()
  await expect.element(carbon.getByRole('alert')).toHaveTextContent(INTERRUPTED)
  await expect.element(useButton('Carbon Design System')).toBeEnabled()
  await expect
    .element(row('Fluent 2 Design System').getByRole('alert'))
    .not.toBeInTheDocument()
})

test('a member who cannot add skills sees why instead of a button, and every row links to its examples in a new tab', async () => {
  await mount(() => Promise.reject(new Error('no post expected')), false)
  for (const title of [
    'Carbon Design System',
    'Fluent 2 Design System',
    'デジタル庁デザインシステム',
  ]) {
    await expect.element(row(title).getByRole('button')).not.toBeInTheDocument()
    await expect
      .element(
        row(title).getByText(
          'このワークスペースではスキルを追加できないため、使えません。',
        ),
      )
      .toBeVisible()
    await expect
      .element(
        row(title).getByRole('link', {
          name: /^作例を見る\s*（新しいタブで開きます）$/u,
        }),
      )
      .toHaveAttribute('target', '_blank')
  }
  await expect
    .element(
      page.getByText(
        'まだありません。自分たちのスキルは「スキルを投稿」から追加できます。',
      ),
    )
    .toBeVisible()
})
