import type { TKey } from '~/i18n/messages'

export type SkillStarterId = 'carbon' | 'fluent' | 'dads'

export type SkillStarter = {
  id: SkillStarterId
  repository: string
  path: string
  url: string
  preview: string
  title: TKey
  short: TKey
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
    title: `skills.starter.${id}.title`,
    short: `skills.starter.${id}.short`,
    description: `skills.starter.${id}.body`,
  }
}

export const SKILL_STARTERS: readonly SkillStarter[] = [
  designSystemSkill('carbon'),
  designSystemSkill('fluent'),
  designSystemSkill('dads'),
]

export function skillStarter(id: SkillStarterId): SkillStarter {
  return SKILL_STARTERS.find((starter) => starter.id === id)!
}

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

const IMPORTED_TREE =
  /^https:\/\/github\.com\/([^/]+\/[^/]+)\/tree\/[0-9a-f]{40}\/(.+)$/u

export function officialStarterOf(
  sourceUrl: string | null,
): SkillStarter | undefined {
  const match = IMPORTED_TREE.exec(sourceUrl ?? '')
  if (!match) return undefined
  const [, repository, path] = match
  return SKILL_STARTERS.find(
    (starter) =>
      starter.repository === repository!.toLowerCase() && starter.path === path,
  )
}

export const SKILL_USE_PATH = '/skills/use'
