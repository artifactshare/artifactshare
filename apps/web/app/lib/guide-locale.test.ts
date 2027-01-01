import { describe, expect, test } from 'vitest'

import { BLOG_PATH, BLOG_POSTS, blogPostPath } from '~/lib/blog'
import {
  getUpdatesDetailSlug,
  isPublicPagePath,
  pathGuideLocale,
} from '~/lib/guide-locale'
import { GUIDES } from '~/lib/guides'

describe('guide-locale updates paths', () => {
  test('treats the landing URL pair as public', () => {
    expect(isPublicPagePath('/')).toBe(true)
    expect(isPublicPagePath('/ja')).toBe(true)
    expect(pathGuideLocale('/')).toBe('en')
    expect(pathGuideLocale('/ja')).toBe('ja')
  })
  test('treats CLI guides as public locale pairs', () => {
    expect(isPublicPagePath('/guides/cli')).toBe(true)
    expect(isPublicPagePath('/ja/guides/cli')).toBe(true)
    expect(pathGuideLocale('/guides/cli')).toBe('en')
    expect(pathGuideLocale('/ja/guides/cli')).toBe('ja')
  })
  test.each(GUIDES)(
    'treats the $slug guide as a public locale pair',
    (guide) => {
      const path = `/guides/${guide.slug}`
      expect(isPublicPagePath(path)).toBe(true)
      expect(isPublicPagePath(`/ja${path}`)).toBe(true)
      expect(pathGuideLocale(path)).toBe('en')
      expect(pathGuideLocale(`/ja${path}`)).toBe('ja')
    },
  )
  test('treats list pages as public', () => {
    expect(isPublicPagePath('/updates')).toBe(true)
    expect(isPublicPagePath('/ja/updates')).toBe(true)
    expect(pathGuideLocale('/updates')).toBe('en')
    expect(pathGuideLocale('/ja/updates')).toBe('ja')
  })

  test('treats detail pages as public with prefix matching', () => {
    expect(isPublicPagePath('/updates/2026-07-02-link-share-ogp')).toBe(true)
    expect(isPublicPagePath('/ja/updates/2026-07-02-link-share-ogp')).toBe(true)
    expect(pathGuideLocale('/updates/2026-07-02-link-share-ogp')).toBe('en')
    expect(pathGuideLocale('/ja/updates/2026-07-02-link-share-ogp')).toBe('ja')
  })

  test('treats the blog as public in Japanese only', () => {
    for (const path of [BLOG_PATH, ...BLOG_POSTS.map(blogPostPath)]) {
      expect(pathGuideLocale(path)).toBe('ja')
      expect(isPublicPagePath(path.replace('/ja', ''))).toBe(false)
    }
    expect(isPublicPagePath(`${BLOG_PATH}/unknown`)).toBe(false)
  })

  test('rejects invalid slug shapes', () => {
    expect(isPublicPagePath('/updates/UPPER')).toBe(false)
    expect(isPublicPagePath('/updates/foo/bar')).toBe(false)
    expect(pathGuideLocale('/updates/invalid slug')).toBeNull()
  })

  test('extracts normalized detail slugs', () => {
    expect(getUpdatesDetailSlug('/ja/updates/sample///')).toBe('sample')
    expect(getUpdatesDetailSlug('/updates/foo/bar')).toBeNull()
  })
})
