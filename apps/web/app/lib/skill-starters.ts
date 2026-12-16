import type { Locale, TKey } from '~/i18n/messages'

export type SkillStarterId = 'fluent' | 'carbon' | 'dads'

export type SkillStarter = {
  id: SkillStarterId
  repository: string
  path: string
  url: string
  preview: Record<Locale, string>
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
    preview: {
      en: `/skills/official/${id}-en.webp`,
      ja: `/skills/official/${id}.webp`,
    },
    title: `skills.starter.${id}.title`,
    short: `skills.starter.${id}.short`,
    description: `skills.starter.${id}.body`,
  }
}

export const SKILL_STARTERS: readonly SkillStarter[] = [
  designSystemSkill('fluent'),
  designSystemSkill('carbon'),
  designSystemSkill('dads'),
]

const officialRank = (skill: { official?: SkillStarterId | null }) =>
  skill.official
    ? SKILL_STARTERS.findIndex((starter) => starter.id === skill.official)
    : SKILL_STARTERS.length

export function officialsFirstInOrder(
  a: { official?: SkillStarterId | null },
  b: { official?: SkillStarterId | null },
): number {
  return officialRank(a) - officialRank(b)
}

export function skillStarter(id: SkillStarterId): SkillStarter {
  return SKILL_STARTERS.find((starter) => starter.id === id)!
}

export function starterOfId(id: string): SkillStarter | undefined {
  return SKILL_STARTERS.find((starter) => starter.id === id)
}

export function officialSkillPath(id: SkillStarterId): string {
  return `/skills/official/${id}`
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

type ShownSkill = {
  title: string
  description?: string
  official?: SkillStarterId | null
}

export function shownSkillTitle(
  t: (key: TKey) => string,
  skill: ShownSkill,
): string {
  return skill.official ? t(skillStarter(skill.official).title) : skill.title
}

export function shownSkillDescription(
  t: (key: TKey) => string,
  skill: ShownSkill & { description: string },
): string {
  return skill.official
    ? t(skillStarter(skill.official).description)
    : skill.description
}
