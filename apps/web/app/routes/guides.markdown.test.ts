import { describe, expect, test } from 'vitest'
import type { Locale } from '~/i18n/messages'
import { GUIDES, guideCopy } from '~/lib/guides'
import { discoveredRoutes, resolveRoute } from '~/test/discovered-routes'
import { loader } from './_public/($locale)/guides.$slug[.]md'
import { loader as pricingLoader } from './pricing[.]md'

const ROOT_RELATIVE_TARGET = /\]\(<?\/|^\[[^\]]+\]:\s*\/|(?:href|src)="\//m
const labels = {
  en: { verified: 'Last verified', next: 'Read next' },
  ja: { verified: '最終確認日', next: '次に読む' },
} as const
const pages = GUIDES.flatMap((guide) => [
  { ...guide, locale: 'en' as const },
  { ...guide, locale: 'ja' as const },
])
const pagePath = (slug: string, locale: Locale) =>
  `${locale === 'ja' ? '/ja' : ''}/guides/${slug}`

function load(slug: string, locale: Locale) {
  return loader({
    params: locale === 'ja' ? { locale, slug } : { slug },
  } as never)
}

describe('guide Markdown', () => {
  test.each(pages)(
    'serves $slug as standalone $locale Markdown',
    async ({ slug, locale, next, verifiedDate }) => {
      const response = load(slug, locale)
      const body = await response.text()
      const [heading, , verified] = body.split('\n')
      const label = labels[locale]

      expect(response.status).toBe(200)
      expect(response.headers.get('Content-Type')).toBe(
        'text/markdown; charset=utf-8',
      )
      expect(heading).toMatch(/^# \S/)
      expect(verified).toBe(`${label.verified}: ${verifiedDate}`)
      expect(body).not.toMatch(ROOT_RELATIVE_TARGET)
      expect(body.trimEnd().split('\n').at(-1)).toBe(
        `${label.next}: [${guideCopy(next, locale).title}](https://artifactshare.com${pagePath(next, locale)}.md)`,
      )
    },
  )

  test('uses the same cache and CORS headers as /pricing.md', () => {
    expect(Object.fromEntries(load('bots', 'en').headers)).toEqual(
      Object.fromEntries(pricingLoader().headers),
    )
  })

  test('answers 404 for an unknown guide or locale', () => {
    const notFound = expect.objectContaining({ status: 404 })
    expect(() => load('unknown', 'en')).toThrow(notFound)
    expect(() =>
      loader({ params: { locale: 'fr', slug: 'bots' } } as never),
    ).toThrow(notFound)
  })

  test('the .md URL wins over the page route for every guide', () => {
    const routes = discoveredRoutes()
    for (const { slug, locale } of pages) {
      const page = resolveRoute(routes, pagePath(slug, locale))
      const markdown = resolveRoute(routes, `${pagePath(slug, locale)}.md`)

      expect(page.leafPath).toBe('guides/:slug')
      expect(markdown.leafPath).toBe('guides/:slug.md')
      expect(markdown.params).toEqual(page.params)
    }
  })
})
