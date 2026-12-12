import type { TKey } from '~/i18n/messages'

export type SkillStarter = {
  id: string
  url: string
  title: TKey
  description: TKey
}

const STARTERS_REPOSITORY =
  'https://github.com/artifactshare/skills/tree/main/skills'

export const SKILL_STARTERS: readonly SkillStarter[] = [
  {
    id: 'standard-doc',
    url: `${STARTERS_REPOSITORY}/standard-doc`,
    title: 'skills.starter.standardDoc.title',
    description: 'skills.starter.standardDoc.body',
  },
  {
    id: 'meeting-minutes',
    url: `${STARTERS_REPOSITORY}/meeting-minutes`,
    title: 'skills.starter.minutes.title',
    description: 'skills.starter.minutes.body',
  },
  {
    id: 'monthly-report',
    url: `${STARTERS_REPOSITORY}/monthly-report`,
    title: 'skills.starter.monthly.title',
    description: 'skills.starter.monthly.body',
  },
]
