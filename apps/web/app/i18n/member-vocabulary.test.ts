import { expect, test } from 'vitest'
import ja from './ja.json'

// The project members dialog, the bot surfaces and Settings > Bots describe
// one object, so a reader who learns a word on one of them must find the same
// word on the others. The glossary bans a word for the whole catalog; these
// synonyms stay legitimate elsewhere (a billing contributor seat, a per-file
// viewer), so the ban is scoped to these key prefixes instead.

const SURFACES = [
  'audienceDialog.bot.',
  'project.bots.',
  'projectShareDefaults.',
  'team.bots',
]

const BANNED: Record<string, string> = {
  ボット: 'bot',
  投稿者: '投稿可',
  閲覧者: '閲覧のみ',
  関係者: 'メンバー',
}

const catalog = ja as Record<string, string>

const surfaceKeys = Object.keys(catalog).filter((key) =>
  SURFACES.some((prefix) => key.startsWith(prefix)),
)

test('the member and bot surfaces name each role and each actor one way', () => {
  expect(surfaceKeys.length).toBeGreaterThan(40)
  const violations = surfaceKeys.flatMap((key) =>
    Object.entries(BANNED)
      .filter(([word]) => catalog[key]?.includes(word))
      .map(([word, use]) => ({ key, word, use })),
  )

  expect(violations).toEqual([])
})
