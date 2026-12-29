import { act } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import {
  createMemoryRouter,
  redirect,
  RouterProvider,
  useLoaderData,
} from 'react-router'
import { afterEach, expect, test, vi } from 'vitest'
import { page } from 'vitest/browser'
import { AppToaster } from '~/components/app/app-toaster'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import { LocaleProvider } from '~/hooks/use-t'
import { SKILL_STARTERS } from '~/lib/skill-starters'
import type { OfficialSkill } from '~/services/skill/skill-official.server'
import type {
  OfficialSkillPageData,
  SkillsPageData,
} from './+lib/skills.server'
import type { Route as ListRoute } from './+types/skills'
import type { Route as OfficialRoute } from './+types/skills.official.$starterId'
import SkillsPage from './skills'
import OfficialSkillPage from './skills.official.$starterId'
import '~/app.css'

const FAILED =
  '公式スキルを追加できませんでした。時間をおいてもう一度お試しください。'
const NOT_ALLOWED =
  'このワークスペースではスキルを追加できないため、公式スキルを既定にできません。'

let root: Root | undefined
afterEach(() => {
  root?.unmount()
  root = undefined
  document.body.replaceChildren()
  vi.unstubAllGlobals()
})

function List() {
  const loaderData = useLoaderData<SkillsPageData>()
  return <SkillsPage {...({ loaderData } as ListRoute.ComponentProps)} />
}

function Official() {
  const loaderData = useLoaderData<OfficialSkillPageData>()
  return (
    <OfficialSkillPage
      {...({ loaderData } as unknown as OfficialRoute.ComponentProps)}
    />
  )
}

async function mount(
  path: string,
  state: { officials: OfficialSkill[]; canAdd: boolean },
) {
  const router = createMemoryRouter(
    [
      {
        path: '/skills',
        Component: List,
        loader: (): SkillsPageData => ({
          setup: 'done',
          catalog: {
            skills: [],
            chain: {
              project: null,
              user: null,
              workspace: null,
              effective: null,
            },
          },
          officials: state.officials.map((official) => ({ ...official })),
        }),
      },
      {
        path: '/skills/official/:starterId',
        Component: Official,
        loader: ({ params }) => {
          const found = state.officials.find(
            (official) => official.starter === params.starterId,
          )
          if (found?.instance) throw redirect(`/skills/${found.instance.id}`)
          return { starter: params.starterId, canAdd: state.canAdd }
        },
      },
      { path: '/skills/:id', Component: () => <h1>skill page</h1> },
    ],
    { initialEntries: [path] },
  )
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  await act(async () =>
    root?.render(
      <LocaleProvider locale="ja">
        <TooltipProvider>
          <RouterProvider router={router} />
          <AppToaster />
        </TooltipProvider>
      </LocaleProvider>,
    ),
  )
  return router
}

const notAdded = (): OfficialSkill[] =>
  SKILL_STARTERS.map((starter) => ({
    starter: starter.id,
    instance: null,
    myDefault: false,
  }))

function add(officials: OfficialSkill[], official: OfficialSkill) {
  officials[officials.findIndex((o) => o.starter === official.starter)] =
    official
}

const row = (title: string) =>
  page.getByRole('listitem').filter({ hasText: title })

test('the list shows every official skill as already there, with no button, each opening its page or the workspace’s skill', async () => {
  const officials = notAdded()
  add(officials, {
    starter: 'carbon',
    instance: { id: 's1', name: 'carbon', title: 'carbon' },
    myDefault: true,
  })
  await mount('/skills', { officials, canAdd: true })
  await expect
    .element(page.getByRole('heading', { name: '公式スキル' }))
    .toBeVisible()
  const carbon = row('Carbon Design System')
  await expect.element(carbon.getByText('あなたの既定')).toBeVisible()
  await expect
    .element(carbon.getByRole('link', { name: 'Carbon Design System' }))
    .toHaveAttribute('href', '/skills/s1')
  await expect
    .element(
      row('Fluent 2 Design System').getByRole('link', {
        name: 'Fluent 2 Design System',
      }),
    )
    .toHaveAttribute('href', '/skills/official/fluent')
  for (const title of [
    'Carbon Design System',
    'Fluent 2 Design System',
    'デジタル庁デザインシステム',
  ]) {
    await expect.element(row(title).getByRole('button')).not.toBeInTheDocument()
    await expect
      .element(
        row(title).getByRole('link', {
          name: /^作例を見る\s*（新しいタブで開きます）$/u,
        }),
      )
      .toHaveAttribute('target', '_blank')
  }
})

test('making an official skill my default from its page adds it and moves to the workspace’s skill', async () => {
  const officials = notAdded()
  const sent: unknown[] = []
  let release: () => void = () => {}
  const released = new Promise<void>((resolve) => (release = resolve))
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    sent.push(JSON.parse(String(init.body)))
    await released
    add(officials, {
      starter: 'fluent',
      instance: { id: 's2', name: 'fluent', title: 'fluent' },
      myDefault: true,
    })
    return Response.json({
      project_id: null,
      skill: { id: 's2', name: 'fluent' },
    })
  })
  const router = await mount('/skills/official/fluent', {
    officials,
    canAdd: true,
  })
  await expect
    .element(
      page.getByRole('heading', { level: 1, name: 'Fluent 2 Design System' }),
    )
    .toBeVisible()
  await expect
    .element(
      page.getByText('Fluent 2 Design Systemのスキルで、〇〇を HTML で作って'),
    )
    .toBeVisible()
  await page.getByRole('button', { name: '自分の既定にする' }).click()
  const adding = page.getByRole('button', {
    name: '公式スキルを追加しています…',
  })
  await expect.element(adding).toHaveAttribute('aria-disabled', 'true')
  await expect
    .element(
      page
        .getByRole('status')
        .filter({ hasText: '公式スキルを追加しています…' }),
    )
    .toBeInTheDocument()
  await adding.click({ force: true })
  release()
  await expect
    .element(page.getByRole('heading', { name: 'skill page' }))
    .toBeVisible()
  expect(router.state.location.pathname).toBe('/skills/s2')
  expect(sent).toEqual([{ skill_id: 'fluent' }])
})

test('the official page says why when the skill cannot be added', async () => {
  vi.stubGlobal('fetch', async () =>
    Response.json(
      { error: { code: 'source-unavailable', message: 'x' } },
      { status: 409 },
    ),
  )
  await mount('/skills/official/carbon', {
    officials: notAdded(),
    canAdd: true,
  })
  await page.getByRole('button', { name: '自分の既定にする' }).click()
  await expect.element(page.getByRole('alert')).toHaveTextContent(FAILED)
  await expect
    .element(page.getByRole('button', { name: '自分の既定にする' }))
    .toBeEnabled()
})

test('where the workspace cannot add skills, the official page explains instead of offering the button', async () => {
  vi.stubGlobal('fetch', () => {
    throw new Error('no request expected')
  })
  await mount('/skills/official/dads', {
    officials: notAdded(),
    canAdd: false,
  })
  await expect.element(page.getByText(NOT_ALLOWED)).toBeVisible()
  await expect
    .element(page.getByRole('button', { name: '自分の既定にする' }))
    .not.toBeInTheDocument()
})
