import { describe, expect, test } from 'vitest'
import en from '~/i18n/en.json'
import ja from '~/i18n/ja.json'
import { PRICING_COPY } from './pricing-content'
import { SHAREABLE_FORMATS } from './shareable-formats'

const LISTS_FORMATS = /HTML(?:[、,・ ]+| や | or | and | \/ )Markdown/

function strings(value: unknown): string[] {
  if (typeof value === 'string') return [value]
  if (Array.isArray(value)) return value.flatMap(strings)
  if (value && typeof value === 'object')
    return Object.values(value).flatMap(strings)
  return []
}

describe('shareable formats', () => {
  test.each([
    ['en', en],
    ['ja', ja],
  ] as const)(
    'every %s message that lists formats names PDF and video too',
    (_, messages) => {
      const lists = Object.entries(messages).filter(([, text]) =>
        LISTS_FORMATS.test(text),
      )
      for (const [key, text] of lists) {
        expect(text, key).toMatch(/PDF/)
        expect(text, key).toMatch(/MP4|video|動画/)
      }
    },
  )

  test.each(['en', 'ja'] as const)(
    'the %s pricing page lists the same formats as every other page',
    (locale) => {
      const listed = strings(PRICING_COPY[locale]).filter((text) =>
        LISTS_FORMATS.test(text),
      )
      expect(listed.length).toBeGreaterThan(0)
      for (const text of listed)
        expect(text).toContain(SHAREABLE_FORMATS[locale])
    },
  )
})
