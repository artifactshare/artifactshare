import type { SkillCatalogEntry } from '~/services/skill/skill-catalog.server'

export const SKILL_FILTERS = ['all', 'defaults', 'mine'] as const
export type SkillFilter = (typeof SKILL_FILTERS)[number]

export function readSkillFilter(value: string | null): SkillFilter {
  return value === 'defaults' || value === 'mine' ? value : 'all'
}

function matchesFilter(skill: SkillCatalogEntry, filter: SkillFilter) {
  switch (filter) {
    case 'all':
      return true
    case 'defaults':
      return skill.defaults.length > 0
    case 'mine':
      return skill.mine
  }
}

function matchesQuery(skill: SkillCatalogEntry, query: string) {
  if (query === '') return true
  const needle = query.toLocaleLowerCase()
  return [skill.name, skill.title, skill.description].some((text) =>
    text.toLocaleLowerCase().includes(needle),
  )
}

export function skillFilterCounts(skills: SkillCatalogEntry[]) {
  return Object.fromEntries(
    SKILL_FILTERS.map((filter) => [
      filter,
      skills.filter((skill) => matchesFilter(skill, filter)).length,
    ]),
  ) as Record<SkillFilter, number>
}

export function filterSkills(
  skills: SkillCatalogEntry[],
  filter: SkillFilter,
  query: string,
) {
  const trimmed = query.trim()
  return skills.filter(
    (skill) => matchesFilter(skill, filter) && matchesQuery(skill, trimmed),
  )
}

export function skillsUrl(filter: SkillFilter, query: string) {
  const params = new URLSearchParams()
  if (filter !== 'all') params.set('show', filter)
  if (query.trim() !== '') params.set('q', query.trim())
  const search = params.toString()
  return search ? `/skills?${search}` : '/skills'
}
