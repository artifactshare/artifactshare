import { describe, expect, test } from 'vitest'
import en from './en.json'
import ja from './ja.json'

const HOME_AS_PAGE_NAME = new Set([
  'root.error.missing.description',
  'tb.home',
  'tb.homeView',
  'vw.homeLink',
  'project.home',
  'project.homeTitle',
])

describe('glossary (docs/reference/design-system.md §12.3)', () => {
  test.each([
    ['公開範囲', 'say 共有範囲'],
    ['参加者', 'say メンバー, or name what the people do'],
    ['AI から使う', 'say AI と使う'],
    ['AI での使い方', 'say AI と使う'],
  ])('no Japanese message says %s (%s)', (word) => {
    const found = Object.entries(ja).filter(([, text]) => text.includes(word))
    expect(found).toEqual([])
  })

  test('Japanese uses ホーム only as a page name', () => {
    const found = Object.entries(ja)
      .filter(([, text]) => text.includes('ホーム'))
      .map(([key]) => key)
      .filter((key) => !HOME_AS_PAGE_NAME.has(key))
    expect(found).toEqual([])
  })

  test('English calls the AI page "Use with AI"', () => {
    const found = Object.entries(en).filter(([, text]) =>
      /Using with AI/.test(text),
    )
    expect(found.map(([key]) => key)).toEqual([])
  })
})
