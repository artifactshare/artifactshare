import { afterEach, expect, test } from 'vitest'
import { createRoot, type Root } from 'react-dom/client'
import { MemoryRouter } from 'react-router'
import { page, userEvent } from 'vitest/browser'
import { LocaleProvider } from '~/hooks/use-t'
import type { Locale } from '~/i18n/messages'
import { SKILL_SHOWCASE_URLS } from '~/routes/_protected/+lib/skill-starters'
import type { VersionSkillLabel } from '~/services/skill/skill-read.server'
import { VersionWidget } from './version-widget'
import type { VersionRow } from './version-history-types'
import '~/app.css'

let root: Root | undefined
afterEach(() => {
  root?.unmount()
  document.body.replaceChildren()
})

const catalogSkill: VersionSkillLabel = {
  kind: 'catalog',
  id: 'skill-1',
  title: 'JTCC標準デザイン',
  version: 2,
}
const officialSkill: VersionSkillLabel = {
  kind: 'official',
  starter: 'carbon',
}
const followed: VersionRow = {
  id: 'v2',
  ordinal: 2,
  createdAt: '2026-12-11T00:00:00Z',
  sizeBytes: 12000,
  isCurrent: true,
  isDisplayed: true,
  skill: catalogSkill,
}
const plain: VersionRow = {
  id: 'v1',
  ordinal: 1,
  createdAt: '2026-12-10T00:00:00Z',
  sizeBytes: 11000,
  isCurrent: false,
  skill: null,
}

async function render(
  versions: VersionRow[],
  {
    width = 1024,
    skill = versions.find((version) => version.isDisplayed)?.skill ?? null,
    canViewHistory = true,
    artifactId = 'doc0000001',
    appOrigin = 'https://artifactshare.com',
    locale = 'en',
  }: {
    width?: number
    skill?: VersionSkillLabel | null
    canViewHistory?: boolean
    artifactId?: string
    appOrigin?: string
    locale?: Locale
  } = {},
) {
  await page.viewport(width, 768)
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  root.render(
    <MemoryRouter>
      <LocaleProvider locale={locale}>
        <VersionWidget
          versions={versions}
          skill={skill}
          artifactId={artifactId}
          appOrigin={appOrigin}
          canViewHistory={canViewHistory}
          onOpenHistory={() => {}}
        />
      </LocaleProvider>
    </MemoryRouter>,
  )
}

test('the version chip names the skill title the displayed version followed and links to it', async () => {
  await render([followed, plain])
  const chip = page.getByRole('button', { name: 'Skill: JTCC標準デザイン v2' })
  await expect.element(chip).toHaveTextContent('JTCC標準デザイン')
  // The version stays at the right edge, where it sits on every page.
  const version = page.getByRole('button', { name: 'Version status: v2' })
  expect(chip.element().getBoundingClientRect().right).toBeLessThanOrEqual(
    version.element().getBoundingClientRect().left,
  )

  await userEvent.click(chip)
  await expect
    .element(page.getByText('This version followed JTCC標準デザイン v2.'))
    .toBeVisible()
  await expect
    .element(page.getByRole('link', { name: 'Open skill' }))
    .toHaveAttribute('href', '/skills/skill-1')
  await expect
    .element(page.getByRole('button', { name: 'Close' }))
    .toHaveFocus()

  await userEvent.keyboard('{Escape}')
  await expect.element(chip).toHaveFocus()
  await expect
    .element(page.getByText('This version followed JTCC標準デザイン v2.'))
    .not.toBeInTheDocument()
})

test('a viewer who cannot use the skill is sent to its file, and told so', async () => {
  await render([followed], { skill: { ...catalogSkill, kind: 'file' } })
  await userEvent.click(
    page.getByRole('button', { name: 'Skill: JTCC標準デザイン v2' }),
  )
  await expect
    .element(page.getByRole('link', { name: 'Open skill file' }))
    .toHaveAttribute('href', '/a/skill-1')
  await expect
    .element(page.getByText(/redo it with another skill/))
    .not.toBeInTheDocument()
})

test('a version made without a skill shows only the version chip', async () => {
  await render([{ ...plain, isCurrent: true, isDisplayed: true }])
  await expect
    .element(page.getByRole('button', { name: 'Version status: v1' }))
    .toBeVisible()
  expect(document.querySelector('[aria-label^="Skill:"]')).toBeNull()
})

test.for([
  ['catalog', followed],
  ['official', { ...followed, skill: officialSkill }],
] as const)(
  'below the tablet breakpoint the %s skill chip is hidden like the version chip',
  async ([, version]) => {
    await render([version, plain], { width: 1023 })
    await expect
      .element(page.getByRole('button', { name: 'Version status: v2' }))
      .not.toBeInTheDocument()
    await expect
      .element(page.getByRole('button', { name: /^Skill: / }))
      .not.toBeInTheDocument()

    root?.unmount()
    document.body.replaceChildren()
    await render([version, plain], { width: 1024 })
    await expect
      .element(page.getByRole('button', { name: 'Version status: v2' }))
      .toBeVisible()
    await expect
      .element(page.getByRole('button', { name: /^Skill: / }))
      .toBeVisible()
  },
)

test.for([390, 768, 1023])(
  'a signed-out viewer at %ipx does not see the skill chip either',
  async (width) => {
    await render([], { skill: officialSkill, canViewHistory: false, width })
    await expect
      .element(page.getByRole('button', { name: 'Skill: Official · Carbon' }))
      .not.toBeInTheDocument()
  },
)

test('a phone without a skill keeps the frame clear', async () => {
  await render([{ ...plain, isCurrent: true, isDisplayed: true }], {
    width: 390,
  })
  await expect
    .element(page.getByRole('button', { name: 'Version status: v1' }))
    .not.toBeInTheDocument()
  expect(document.querySelector('[aria-label^="Skill:"]')).toBeNull()
})

test('an official skill is named as official and offers its examples and a way to use it', async () => {
  await render([{ ...followed, skill: officialSkill }])
  const chip = page.getByRole('button', { name: 'Skill: Official · Carbon' })
  await expect.element(chip).toHaveTextContent('Official · Carbon')

  await userEvent.click(chip)
  await expect
    .element(page.getByRole('heading', { name: 'Official skill' }))
    .toBeVisible()
  await expect
    .element(
      page.getByText(
        'This version followed the official skill Carbon Design System.',
      ),
    )
    .toBeVisible()
  const examples = page.getByRole('link', { name: /^See examples/ })
  await expect
    .element(examples)
    .toHaveAttribute('href', SKILL_SHOWCASE_URLS.carbon.en)
  await expect.element(examples).toHaveAttribute('target', '_blank')
  await expect
    .element(page.getByRole('link', { name: 'Use this skill' }))
    .toHaveAttribute('href', 'https://artifactshare.com/skills/use')
  await expect
    .element(page.getByText(/redo it with another skill/))
    .not.toBeInTheDocument()
})

test('in Japanese the official skill links to the Japanese examples', async () => {
  await render([], {
    skill: officialSkill,
    canViewHistory: false,
    locale: 'ja',
  })
  await userEvent.click(
    page.getByRole('button', { name: 'スキル: 公式 · Carbon' }),
  )
  await expect
    .element(page.getByRole('link', { name: /^作例を見る/ }))
    .toHaveAttribute('href', SKILL_SHOWCASE_URLS.carbon.ja)
})

test.for(['en', 'ja'] as const)(
  'the %s official skill showcase does not offer a link back to itself',
  async (showcase) => {
    const showcaseId = new URL(
      SKILL_SHOWCASE_URLS.carbon[showcase],
    ).hostname.split('.')[0]
    await render([], {
      skill: officialSkill,
      canViewHistory: false,
      artifactId: showcaseId,
    })
    await userEvent.click(
      page.getByRole('button', { name: 'Skill: Official · Carbon' }),
    )
    await expect
      .element(page.getByRole('link', { name: 'Use this skill' }))
      .toBeVisible()
    await expect
      .element(page.getByRole('link', { name: /^See examples/ }))
      .not.toBeInTheDocument()
  },
)

test('a signed-out viewer sees the official skill chip but no version chip', async () => {
  await render([], { skill: officialSkill, canViewHistory: false })
  await expect
    .element(page.getByRole('button', { name: 'Skill: Official · Carbon' }))
    .toBeVisible()
  expect(document.querySelector('[aria-label^="Version status"]')).toBeNull()

  root?.unmount()
  document.body.replaceChildren()
  await render([], { skill: null, canViewHistory: false })
  expect(document.querySelector('[aria-label^="Skill:"]')).toBeNull()
})

test.for([390, 1023])(
  'at %ipx a newer version is announced with a notice that closes',
  async (width) => {
    await page.viewport(width, 768)
    const host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
    root.render(
      <MemoryRouter>
        <LocaleProvider locale="en">
          <VersionWidget
            versions={[followed, plain]}
            hasNewerVersion
            onOpenHistory={() => {}}
          />
        </LocaleProvider>
      </MemoryRouter>,
    )
    const notice = page.getByText('A new version is available')
    await expect.element(notice).toBeVisible()
    await userEvent.click(page.getByRole('button', { name: 'Dismiss notice' }))
    await expect.element(notice).not.toBeInTheDocument()
  },
)

test.for([
  [1023, 'More'],
  [1024, 'Version status: v2'],
] as const)(
  'at %ipx the version popover opened from the revisit notice returns focus to %s',
  async ([width, returnTo]) => {
    const opened: Array<HTMLElement | null | undefined> = []
    const renderWidget = async () => {
      root?.unmount()
      document.body.replaceChildren()
      await page.viewport(width, 768)
      const host = document.createElement('div')
      document.body.appendChild(host)
      root = createRoot(host)
      root.render(
        <MemoryRouter>
          <LocaleProvider locale="en">
            <button type="button" data-viewer-more-menu-trigger>
              More
            </button>
            <VersionWidget
              versions={[followed, plain]}
              onOpenHistory={(returnFocusTo) => opened.push(returnFocusTo)}
              revisitContext={{
                entryCurrentVersionId: 'v2',
                version: { kind: 'ordinal', from: 1, to: 2 },
                commentCount: 0,
                newCommentMessages: [],
              }}
            />
          </LocaleProvider>
        </MemoryRouter>,
      )
      await userEvent.click(page.getByRole('button', { name: /^Updated v1/ }))
    }
    const expected = () =>
      page.getByRole('button', { name: returnTo, exact: true })

    await renderWidget()
    await userEvent.click(page.getByRole('button', { name: 'Close' }))
    await expect.element(expected()).toHaveFocus()

    await renderWidget()
    await userEvent.click(page.getByRole('button', { name: 'Open history' }))
    expect(opened).toEqual([expected().element()])
  },
)
