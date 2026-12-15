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

const SHOWCASE_URLS: Record<SkillStarterId, string> = {
  carbon: 'https://yigcljr4gc.artifactshare.link/',
  fluent: 'https://27rkyva7v2.artifactshare.link/',
  dads: 'https://gf9ldfzkjq.artifactshare.link/',
}

function designSystemSkill(id: SkillStarterId): SkillStarter {
  const path = `skills/${id}`
  return {
    id,
    repository: REPOSITORY,
    path,
    url: `https://github.com/${REPOSITORY}/tree/main/${path}`,
    preview: `/skills/official/${id}.webp`,
    sample: SHOWCASE_URLS[id],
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
