import { describe, expect, test } from 'vitest'
import { renderLocaleMarkup } from '~/test/locale-render'
import { GuideHomeLink, GuideTopbar } from './guide-shell'

describe('GuideTopbar and GuideHomeLink', () => {
  test.each([
    ['en', '/share-with-ai', '/share-with-ai', 'Use with AI', 'Pricing'],
    ['ja', '/ja/share-with-ai', '/ja/share-with-ai', 'AI から使う', '料金'],
    ['en', '/pricing/', '/pricing', 'Use with AI', 'Pricing'],
    ['ja', '/ja/pricing/', '/ja/pricing', 'AI から使う', '料金'],
  ] as const)(
    'keeps the home link and locale nav contract for %s %s',
    (locale, pathname, activeHref, shareWithAiLabel, pricingLabel) => {
      const html = renderLocaleMarkup(
        <GuideTopbar>
          <GuideHomeLink homeLabel="Artifact Share home" />
        </GuideTopbar>,
        { locale, entries: [pathname] },
      )

      expect(html).toContain(`href="${locale === 'ja' ? '/ja' : '/'}"`)
      expect(html).toContain('aria-label="Artifact Share home"')
      expect(html).toContain('ml-auto')
      expect(html).toContain(
        `aria-label="${locale === 'ja' ? 'プロダクト' : 'Product'}"`,
      )
      expect(html).toContain(
        `href="${locale === 'ja' ? '/ja/share-with-ai' : '/share-with-ai'}"`,
      )
      expect(html).toContain(
        `href="${locale === 'ja' ? '/ja/pricing' : '/pricing'}"`,
      )
      expect(html).toContain(`>${shareWithAiLabel}<`)
      expect(html).toContain(`>${pricingLabel}<`)

      const activeLink = `href="${activeHref}"`
      const activeAnchor = (html.match(/<a[^>]*>/g) ?? []).find((anchor) =>
        anchor.includes(activeLink),
      )
      expect(activeAnchor).toContain('aria-current="page"')
      expect(html.match(/aria-current="page"/g)).toHaveLength(1)
    },
  )
})
