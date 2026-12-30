import { describe, expect, test } from 'vitest'
import { guidesHubContent } from './guides-hub-content'
import { getPublicPagePairs } from './public-pages'

const enPaths = new Set(getPublicPagePairs().map((pair) => pair.en))

const listedPaths = (locale: 'en' | 'ja') => {
  const { intro, groups } = guidesHubContent(locale)
  return [
    intro.path,
    ...groups.flatMap((group) => group.entries.map((entry) => entry.path)),
  ]
}

describe('guides hub content', () => {
  test('leads with the intro guide, then features, getting started, and reference', () => {
    expect(listedPaths('en')).toEqual([
      '/guides/what-is-artifact-share',
      '/guides/post-files',
      '/guides/update-files',
      '/guides/who-can-view',
      '/guides/comments',
      '/guides/organize-files',
      '/guides/ai',
      '/guides/meetings',
      '/guides/team',
      '/guides/security',
      '/start',
      '/connect',
      '/guides/cli',
      '/guides/link-sharing',
      '/guides/search',
      '/guides/bots',
      '/guides/workspace-owner',
      '/guides/workspace-admin',
    ])
  })

  test('lists the same pages in the same order in both languages', () => {
    expect(listedPaths('ja')).toEqual(listedPaths('en'))
  })

  test('links only to public pages that exist', () => {
    for (const path of listedPaths('en'))
      expect(enPaths.has(path), path).toBe(true)
  })
})
