import { describe, expect, test } from 'vitest'
import { guidesHubContent } from './guides-hub-content'
import { getPublicPagePairs } from './public-pages'

const enPaths = new Set(getPublicPagePairs().map((pair) => pair.en))

describe('guides hub content', () => {
  test('lists every guide page in both languages in the same order', () => {
    const shape = (locale: 'en' | 'ja') =>
      guidesHubContent(locale).groups.map((group) => [
        group.id,
        group.entries.map((entry) => entry.path),
      ])
    expect(shape('ja')).toEqual(shape('en'))
  })

  test('links only to public pages that exist', () => {
    for (const group of guidesHubContent('en').groups) {
      for (const entry of group.entries) {
        expect(enPaths.has(entry.path), entry.path).toBe(true)
      }
    }
  })

  test('covers every page under /guides', () => {
    const listed = new Set(
      guidesHubContent('en').groups.flatMap((group) =>
        group.entries.map((entry) => entry.path),
      ),
    )
    const guides = [...enPaths].filter((path) => path.startsWith('/guides/'))
    expect(guides.length).toBeGreaterThan(0)
    for (const path of guides) expect(listed.has(path), path).toBe(true)
  })
})
