import { existsSync } from 'node:fs'
import { expect, test } from 'vitest'
import { t, type Locale, type TKey } from '~/lib/i18n'
import {
  SKILL_STARTERS,
  shownSkillDescription,
  shownSkillTitle,
} from './skill-starters'

const translate = (locale: Locale) => (key: TKey) => t(locale, key)

const fromSkillMd = {
  title: 'carbon — SKILL.md heading',
  description: 'Frontmatter description from SKILL.md.',
}

test('an official skill is shown with the title and description of the page language', () => {
  const official = { ...fromSkillMd, official: 'dads' as const }
  expect(shownSkillTitle(translate('en'), official)).toBe(
    'Digital Agency Design System',
  )
  expect(shownSkillTitle(translate('ja'), official)).toBe(
    'デジタル庁デザインシステム',
  )
  expect(shownSkillDescription(translate('en'), official)).toBe(
    t('en', 'skills.starter.dads.body'),
  )
  expect(shownSkillDescription(translate('ja'), official)).toBe(
    t('ja', 'skills.starter.dads.body'),
  )
})

test('any other skill keeps the title and description it was posted with', () => {
  for (const skill of [fromSkillMd, { ...fromSkillMd, official: null }]) {
    expect(shownSkillTitle(translate('ja'), skill)).toBe(fromSkillMd.title)
    expect(shownSkillDescription(translate('ja'), skill)).toBe(
      fromSkillMd.description,
    )
  }
})

test('each official skill has its own preview for each language', () => {
  const previews = SKILL_STARTERS.flatMap((starter) =>
    Object.values(starter.preview),
  )
  expect(new Set(previews).size).toBe(SKILL_STARTERS.length * 2)
  for (const preview of previews)
    expect(existsSync(new URL(`../../public${preview}`, import.meta.url))).toBe(
      true,
    )
})
