import { afterEach, expect, test } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { createMemoryRouter, RouterProvider } from 'react-router'
import { page, userEvent } from 'vitest/browser'
import { TooltipProvider } from '@artifactshare/ui/tooltip'
import { LocaleProvider } from '~/hooks/use-t'
import type { Locale } from '~/i18n/messages'
import type { UserInfo } from '~/lib/user'
import { SKILL_SHOWCASE_URLS } from '~/routes/_protected/+lib/skill-starters'
import type { VersionSkillLabel } from '~/services/skill/skill-read.server'
import { ViewerChrome } from './viewer-chrome'
import '~/app.css'

let root: Root | undefined
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

const artifact = {
  id: 'doc0000001',
  artifactKind: 'html_page' as const,
  storageKey: 'doc0000001/index.html',
  name: 'report.html',
  derivedTitle: 'Quarterly report',
  titleOverride: null,
  ownerId: 'owner-1',
  ownerName: 'Owner Person',
  ownerEmail: 'owner@example.com',
  ownerImage: null,
  ownerInitial: 'O',
  modifiedTime: '2026-12-01T00:00:00.000Z',
  viewCount: 3,
  visibility: 'link' as const,
  canReplaceFile: false,
  canChangeVisibility: false,
}

const viewer: UserInfo = {
  id: 'viewer-1',
  email: 'viewer@example.com',
  name: 'Viewer',
  image: null,
  initial: 'V',
}

const officialSkill: VersionSkillLabel = { kind: 'official', starter: 'carbon' }
const catalogSkill: VersionSkillLabel = {
  kind: 'catalog',
  id: 'skill-1',
  title: 'JTCC標準デザイン',
  version: 2,
}

async function render({
  width,
  skill,
  user = viewer,
  artifactId = artifact.id,
  bodyHref = `/a/${artifact.id}/body?version=v1`,
  locale = 'en',
}: {
  width: number
  skill: VersionSkillLabel | null
  user?: UserInfo | null
  artifactId?: string
  bodyHref?: string | null
  locale?: Locale
}) {
  await page.viewport(width, 800)
  const router = createMemoryRouter(
    [
      {
        path: '/a/:id',
        element: (
          <LocaleProvider locale={locale}>
            <TooltipProvider>
              <ViewerChrome
                bodyHref={bodyHref ?? undefined}
                artifact={{ ...artifact, id: artifactId }}
                user={user}
                renderType="html"
                appOrigin="https://artifactshare.com"
                versionSkill={skill}
                collapsible={false}
              />
            </TooltipProvider>
          </LocaleProvider>
        ),
      },
    ],
    { initialEntries: [`/a/${artifactId}`] },
  )
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(<RouterProvider router={router} />)
  await expect
    .element(page.getByRole('heading', { level: 1 }))
    .toBeInTheDocument()
}

const more = () => page.getByRole('button', { name: 'More', exact: true })
const skillLabel = (name = 'Skill: Official · Carbon') =>
  page.getByRole('menu').getByText(name, { exact: true })

async function openMore() {
  await userEvent.click(more())
  await expect.element(page.getByRole('menu')).toBeVisible()
}

test.for([390, 768, 1023])(
  'at %ipx the More menu names the skill right after the version history and offers its actions',
  async (width) => {
    await render({ width, skill: officialSkill })
    await openMore()
    await expect.element(skillLabel()).toBeVisible()
    const items = page
      .getByRole('menuitem')
      .elements()
      .map((item) => item.textContent)
    const history = items.indexOf('Version history')
    expect(history).toBeGreaterThanOrEqual(0)
    expect(items.slice(history + 1, history + 3)).toEqual([
      'See examples(opens in a new tab)',
      'Use this skill',
    ])
    const examples = page.getByRole('menuitem', { name: /^See examples/ })
    await expect
      .element(examples)
      .toHaveAttribute('href', SKILL_SHOWCASE_URLS.carbon.en)
    await expect.element(examples).toHaveAttribute('target', '_blank')
    await expect
      .element(page.getByRole('menuitem', { name: 'Use this skill' }))
      .toHaveAttribute('href', 'https://artifactshare.com/skills/use')
  },
)

test('from the tablet breakpoint up the skill stays on its chip and the More menu is unchanged', async () => {
  await render({ width: 1024, skill: officialSkill })
  await openMore()
  await expect
    .element(page.getByRole('menuitem', { name: 'Version history' }))
    .toBeVisible()
  const group = document.querySelector('[data-viewer-skill-menu-group]')
  expect(group).not.toBeNull()
  expect(group!.checkVisibility()).toBe(false)
  await expect
    .element(page.getByRole('menuitem', { name: 'Use this skill' }))
    .not.toBeInTheDocument()
})

test('a version made without a skill has no skill entry in the More menu', async () => {
  await render({ width: 390, skill: null })
  await openMore()
  await expect
    .element(page.getByRole('menuitem', { name: 'Version history' }))
    .toBeVisible()
  expect(document.querySelector('[data-viewer-skill-menu-group]')).toBeNull()
  await expect
    .element(page.getByRole('menuitem', { name: 'Use this skill' }))
    .not.toBeInTheDocument()
})

test.for(['en', 'ja'] as const)(
  'the %s official skill showcase does not offer its own examples from the menu',
  async (showcase) => {
    const showcaseId = new URL(
      SKILL_SHOWCASE_URLS.carbon[showcase],
    ).hostname.split('.')[0]!
    await render({ width: 390, skill: officialSkill, artifactId: showcaseId })
    await openMore()
    await expect
      .element(page.getByRole('menuitem', { name: 'Use this skill' }))
      .toBeVisible()
    await expect
      .element(page.getByRole('menuitem', { name: /^See examples/ }))
      .not.toBeInTheDocument()
  },
)

test('a catalog skill opens the skill page', async () => {
  await render({ width: 390, skill: catalogSkill })
  await openMore()
  await expect.element(skillLabel('Skill: JTCC標準デザイン v2')).toBeVisible()
  await expect
    .element(page.getByRole('menuitem', { name: 'Open skill' }))
    .toHaveAttribute('href', '/skills/skill-1')
})

test('a signed-out viewer on the link domain reaches the skill from a More menu shown only below the tablet breakpoint, linked to the app', async () => {
  await render({
    width: 390,
    skill: officialSkill,
    user: null,
    bodyHref: null,
    locale: 'ja',
  })
  await userEvent.click(
    page.getByRole('button', { name: 'その他', exact: true }),
  )
  await expect.element(skillLabel('スキル: 公式 · Carbon')).toBeVisible()
  await expect
    .element(page.getByRole('menuitem', { name: /^作例を見る/ }))
    .toHaveAttribute('href', SKILL_SHOWCASE_URLS.carbon.ja)
  await expect
    .element(page.getByRole('menuitem', { name: 'このスキルを使う' }))
    .toHaveAttribute('href', 'https://artifactshare.com/skills/use')

  await userEvent.keyboard('{Escape}')
  await page.viewport(1023, 800)
  await expect
    .poll(() =>
      document
        .querySelector('[data-viewer-more-menu-trigger]')
        ?.checkVisibility(),
    )
    .toBe(true)
  await page.viewport(1024, 800)
  await expect
    .poll(() =>
      document
        .querySelector('[data-viewer-more-menu-trigger]')
        ?.checkVisibility(),
    )
    .toBe(false)
})

test('a signed-out viewer without a skill or body link has no More menu', async () => {
  await render({ width: 390, skill: null, user: null, bodyHref: null })
  await expect.element(more()).not.toBeInTheDocument()
})
