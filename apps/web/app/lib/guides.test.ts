import { describe, expect, test } from 'vitest'
import { GUIDES, guidePath } from './guides'
import { getPublicPagePairs, getPublicPagePath } from './public-pages'

describe('guide registry', () => {
  test.each(GUIDES)('$slug has a verified date and a next guide', (guide) => {
    expect(guide.verifiedDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
    expect(guide.next).not.toBe(guide.slug)
  })

  test.each(GUIDES)('$slug is a public page in both locales', ({ slug }) => {
    for (const locale of ['en', 'ja'] as const)
      expect(getPublicPagePath(`guides-${slug}`, locale)).toBe(
        guidePath(slug, locale),
      )
  })

  test('every public page under /guides is a registered guide or the CLI reference', () => {
    const listed = getPublicPagePairs()
      .map(({ en }) => en)
      .filter((path) => path.startsWith('/guides/'))

    expect(listed.toSorted()).toEqual(
      [
        '/guides/cli',
        '/guides/private-mobile-design-handoff',
        ...GUIDES.map(({ slug }) => guidePath(slug, 'en')),
      ].toSorted(),
    )
  })
})
