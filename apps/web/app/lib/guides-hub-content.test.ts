import { describe, expect, test } from 'vitest'
import { GUIDES } from './guides'
import { guidesHubContent } from './guides-hub-content'
import { getPublicPagePairs } from './public-pages'

const enPaths = new Set(getPublicPagePairs().map((pair) => pair.en))

const listedPaths = (locale: 'en' | 'ja') => {
  const { start, groups } = guidesHubContent(locale)
  return [
    ...start.entries.map((entry) => entry.path),
    ...groups.flatMap((group) => group.entries.map((entry) => entry.path)),
  ]
}

describe('guides hub content', () => {
  test('starts with the three pages a newcomer needs', () => {
    expect(listedPaths('en').slice(0, 3)).toEqual([
      '/guides/what-is-artifact-share',
      '/start',
      '/connect',
    ])
  })

  test('lists every guide and the CLI reference exactly once', () => {
    expect(listedPaths('en').toSorted()).toEqual(
      [
        ...GUIDES.map(({ slug }) => `/guides/${slug}`),
        '/guides/cli',
        '/start',
        '/connect',
      ].toSorted(),
    )
  })

  test('lists the same pages in the same order in both languages', () => {
    expect(listedPaths('ja')).toEqual(listedPaths('en'))
  })

  test('links only to public pages that exist', () => {
    for (const path of listedPaths('en'))
      expect(enPaths.has(path), path).toBe(true)
  })
})
