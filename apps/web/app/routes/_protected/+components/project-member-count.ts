import type { Translator } from '~/lib/i18n'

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
