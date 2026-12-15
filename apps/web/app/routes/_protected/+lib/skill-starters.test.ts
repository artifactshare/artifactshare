import { expect, test } from 'vitest'
import { SUPPORTED_LOCALES } from '~/i18n/messages'
import { SKILL_STARTERS } from '~/lib/skill-starters'
import {
  isShowcaseOf,
  showcaseUrl,
  SKILL_SHOWCASE_URLS,
} from './skill-starters'

const artifactIdOf = (url: string) => new URL(url).hostname.split('.')[0]

test('each official skill links to the examples in the language of the page', () => {
  for (const starter of SKILL_STARTERS) {
    expect(showcaseUrl(starter.id, 'en')).toBe(
      SKILL_SHOWCASE_URLS[starter.id].en,
    )
    expect(showcaseUrl(starter.id, 'ja')).toBe(
      SKILL_SHOWCASE_URLS[starter.id].ja,
    )
    expect(showcaseUrl(starter.id, 'en')).not.toBe(
      showcaseUrl(starter.id, 'ja'),
    )
  }
})

test('the English and the Japanese examples are both the showcase of their skill, and of no other', () => {
  for (const starter of SKILL_STARTERS) {
    for (const locale of SUPPORTED_LOCALES) {
      const artifactId = artifactIdOf(showcaseUrl(starter.id, locale))
      expect(isShowcaseOf(starter.id, artifactId)).toBe(true)
      for (const other of SKILL_STARTERS)
        if (other.id !== starter.id)
          expect(isShowcaseOf(other.id, artifactId)).toBe(false)
    }
    expect(isShowcaseOf(starter.id, 'doc0000001')).toBe(false)
    expect(isShowcaseOf(starter.id, undefined)).toBe(false)
  }
})
