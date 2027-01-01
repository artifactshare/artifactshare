import { describe, expect, test } from 'vitest'
import { renderLocaleMarkup } from '~/test/locale-render'
import { BLOG_POSTS, blogPostPath } from '~/lib/blog'
import { PublicHeader } from './public-header'

function anchors(html: string) {
  return html.match(/<a[^>]*>/g) ?? []
}

describe('PublicHeader', () => {
  test.each([
    ['en', '/', null],
    ['en', '/pricing/', '/pricing'],
    ['ja', '/ja/pricing', '/ja/pricing'],
    ['en', '/guides/search', '/guides'],
    ['ja', '/ja/guides/cli', '/ja/guides'],
    ['en', '/updates/some-entry', '/updates'],
    ['ja', '/ja/share-with-ai', '/ja/share-with-ai'],
    ['en', '/start', '/guides'],
    ['ja', '/ja/connect', '/ja/guides'],
  ] as const)(
    'shows the same items on %s %s and marks the current section',
    (locale, pathname, currentHref) => {
      const html = renderLocaleMarkup(<PublicHeader />, {
        locale,
        entries: [pathname],
      })
      const prefix = locale === 'ja' ? '/ja' : ''
      for (const path of [
        '/about',
        '/pricing',
        '/share-with-ai',
        '/guides',
        '/updates',
      ]) {
        expect(html).toContain(`href="${prefix}${path}"`)
      }
      expect(html).toContain('href="/sign-in"')
      expect(html).toContain(`href="${prefix}/start"`)
      expect(html).toContain(`href="${locale === 'ja' ? '/ja' : '/'}"`)
      const current = anchors(html).filter((a) =>
        a.includes('aria-current="page"'),
      )
      if (currentHref === null) {
        expect(current).toHaveLength(0)
      } else {
        expect(current).toHaveLength(1)
        expect(current[0]).toContain(`href="${currentHref}"`)
      }
    },
  )

  test.each([
    ['en', '/pricing', '/ja/pricing', '日本語'],
    ['ja', '/ja/guides/search', '/guides/search', 'English'],
    ['ja', '/ja', '/', 'English'],
  ] as const)(
    'switches %s %s to the same page in the other language',
    (locale, pathname, otherHref, label) => {
      const html = renderLocaleMarkup(<PublicHeader />, {
        locale,
        entries: [pathname],
      })
      const link = anchors(html).find((a) => a.includes(`href="${otherHref}"`))
      expect(link).toBeDefined()
      expect(html).toContain(`>${label}<`)
    },
  )

  test('sends a blog reader to the English home, because posts are Japanese only', () => {
    const html = renderLocaleMarkup(<PublicHeader />, {
      locale: 'ja',
      entries: [blogPostPath(BLOG_POSTS[0])],
    })
    const english = anchors(html).find((a) => a.includes('lang="en"'))
    expect(english).toContain('href="/"')
    expect(html).not.toContain('href="/blog')
  })

  test('lets keyboard users skip the header to the page content', () => {
    const html = renderLocaleMarkup(<PublicHeader />, {
      locale: 'ja',
      entries: ['/ja/guides'],
    })
    expect(anchors(html)[0]).toContain('href="#main-content"')
    expect(html).toContain('>本文へ移動<')
  })

  test('offers a phone menu button with an accessible name', () => {
    const html = renderLocaleMarkup(<PublicHeader />, {
      locale: 'ja',
      entries: ['/ja/pricing'],
    })
    expect(html).toContain('aria-label="メニュー"')
  })

  test('sends a signed-in visitor home instead of offering sign-in', () => {
    const html = renderLocaleMarkup(<PublicHeader />, {
      locale: 'ja',
      entries: ['/ja/skills/early-access'],
      rootData: { user: { id: 'u1' } },
    })
    expect(html).toContain('>ホームへ<')
    expect(html).not.toContain('href="/sign-in"')
    expect(html).not.toContain('href="/ja/start"')
  })
})
