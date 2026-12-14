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
    id: 'carbon',
    url: `${STARTERS_REPOSITORY}/carbon`,
    title: 'skills.starter.carbon.title',
    description: 'skills.starter.carbon.body',
  },
  {
    id: 'fluent',
    url: `${STARTERS_REPOSITORY}/fluent`,
    title: 'skills.starter.fluent.title',
    description: 'skills.starter.fluent.body',
  },
  {
    id: 'dads',
    url: `${STARTERS_REPOSITORY}/dads`,
    title: 'skills.starter.dads.title',
    description: 'skills.starter.dads.body',
  },
]
