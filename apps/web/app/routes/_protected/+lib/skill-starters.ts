import type { TKey } from '~/i18n/messages'

type SkillStarterId = 'carbon' | 'fluent' | 'dads'

export type SkillStarter = {
  id: SkillStarterId
  repository: string
  path: string
  url: string
  preview: string
  sample: string
  title: TKey
  description: TKey
}

const REPOSITORY = 'artifactshare/skills'

function designSystemSkill(id: SkillStarterId): SkillStarter {
  const path = `skills/${id}`
  return {
    id,
    repository: REPOSITORY,
    path,
    url: `https://github.com/${REPOSITORY}/tree/main/${path}`,
    preview: `/skills/official/${id}.webp`,
    sample: `/skills/official/${id}-sample.webp`,
    title: `skills.starter.${id}.title`,
    description: `skills.starter.${id}.body`,
  }
}

export const SKILL_STARTERS: readonly SkillStarter[] = [
  designSystemSkill('carbon'),
  designSystemSkill('fluent'),
  designSystemSkill('dads'),
]

const OFFICIAL_VALUE = 'official:'

export function officialSkillValue(starter: SkillStarter): string {
  return `${OFFICIAL_VALUE}${starter.id}`
}

export function starterOfValue(value: string): SkillStarter | undefined {
  return value.startsWith(OFFICIAL_VALUE)
    ? SKILL_STARTERS.find((starter) => officialSkillValue(starter) === value)
    : undefined
}

export function isCopyOf(
  skill: { sourceRepository: string | null; sourcePath: string | null },
  starter: SkillStarter,
): boolean {
  return (
    skill.sourceRepository?.toLowerCase() === starter.repository &&
    skill.sourcePath === starter.path
  )
}
