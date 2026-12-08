import type { Translator } from '~/lib/i18n'

type ProjectMember = { user?: { kind?: 'human' | 'bot' | null } | null }

export function countProjectMembers(entries: ReadonlyArray<ProjectMember>): {
  people: number
  bots: number
} {
  const bots = entries.filter((entry) => entry.user?.kind === 'bot').length
  return { people: entries.length - bots, bots }
}

export function peopleBeforeBots<Entry extends ProjectMember>(
  entries: ReadonlyArray<Entry>,
): Entry[] {
  return [
    ...entries.filter((entry) => entry.user?.kind !== 'bot'),
    ...entries.filter((entry) => entry.user?.kind === 'bot'),
  ]
}

export function memberCountLabel(
  { t, tPlural }: Translator,
  peopleStem:
    | 'projectShareDefaults.count'
    | 'projectShareDefaults.actionWithCount',
  counts: { people: number; bots: number },
): string {
  const people = tPlural(peopleStem, counts.people)
  if (counts.bots === 0) return people
  return t('projectShareDefaults.withBots', {
    members: people,
    bots: tPlural('projectShareDefaults.botCount', counts.bots),
  })
}
