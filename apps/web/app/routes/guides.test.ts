import { existsSync } from 'node:fs'
import { createElement } from 'react'
import { describe, expect, test } from 'vitest'
import { GUIDES, guideCopy, type GuideSlug } from '~/lib/guides'
import type { Locale } from '~/i18n/messages'
import { discoveredRoutes, resolveRoute } from '~/test/discovered-routes'
import { expectLocalePair } from '~/test/locale-documents'
import { renderLocaleMarkup } from '~/test/locale-render'
import { trustedHtmlFixture } from '~/test/trusted-html'
import GuideRoute, { loader, meta } from './_public/($locale)/guides.$slug'
import { loader as movedLoader } from './_public/($locale)/guides.private-mobile-design-handoff'

const slugs = GUIDES.map(({ slug }) => slug)
const pages = slugs.flatMap((slug) => [
  [slug, 'en'] as const,
  [slug, 'ja'] as const,
])
const origin = 'https://artifactshare.com'
const pagePath = (slug: string, locale: Locale) =>
  `${locale === 'ja' ? '/ja' : ''}/guides/${slug}`

function load(slug: string, locale: Locale) {
  return loader({
    params: locale === 'ja' ? { locale, slug } : { slug },
  } as never)
}

describe('guide pages', () => {
  test.each(slugs)('%s serves its own document in each locale', (slug) => {
    const en = load(slug, 'en')
    const ja = load(slug, 'ja')

    expect([en.locale, ja.locale]).toEqual(['en', 'ja'])
    expectLocalePair(en.html, ja.html)
    expect(en.html).toMatch(/<h1[ >]/)
    expect(ja.html).toMatch(/<h1[ >]/)
  })

  test.each(pages)('%s publishes its %s metadata', (slug, locale) => {
    const { title, description } = guideCopy(slug, locale)
    const loaderData = { locale, guide: { slug: slug as GuideSlug } }
    const tags = meta({ loaderData } as never)
    const link = (rel: string, hrefLang?: string) =>
      tags.find(
        (tag) =>
          'rel' in tag &&
          tag.rel === rel &&
          ('hrefLang' in tag ? tag.hrefLang : undefined) === hrefLang,
      )

    const documentTitle = tags.find((tag) => 'title' in tag)
    expect(documentTitle).toEqual({
      title: expect.stringContaining(title),
    })
    expect(documentTitle).toEqual({
      title: expect.stringContaining('Artifact Share'),
    })
    expect(tags).toContainEqual({ name: 'description', content: description })
    expect(link('canonical')).toMatchObject({
      href: `${origin}${pagePath(slug, locale)}`,
    })
    for (const [hrefLang, target] of [
      ['en', 'en'],
      ['ja', 'ja'],
      ['x-default', 'en'],
    ] as const)
      expect(link('alternate', hrefLang)).toMatchObject({
        href: `${origin}${pagePath(slug, target)}`,
      })
    expect(link('alternate')).toEqual({
      tagName: 'link',
      rel: 'alternate',
      type: 'text/markdown',
      href: `${origin}${pagePath(slug, locale)}.md`,
    })
  })

  test.each([
    [
      'en',
      'Read next',
      '/guides/post-files',
      'Post files',
      '/start',
      'Start for free',
    ],
    [
      'ja',
      '次に読む',
      '/ja/guides/post-files',
      'ファイルを投稿する',
      '/ja/start',
      '無料で始める',
    ],
  ] as const)(
    'ends the %s page with the next guide and one way to start',
    (locale, label, nextPath, nextTitle, startPath, start) => {
      const guide = GUIDES.find(({ slug }) => slug === 'what-is-artifact-share')
      const loaderData = {
        locale,
        guide,
        html: trustedHtmlFixture('<h1>Guide</h1><p>Body</p>'),
      }
      const page = renderLocaleMarkup(
        createElement(GuideRoute, { loaderData } as never),
        { locale },
      )
      const ending = page.slice(
        page.indexOf('<p>Body</p>'),
        page.indexOf('</main>'),
      )

      expect(ending).toContain(label)
      expect(ending).toMatch(
        new RegExp(`<a[^>]*href="${nextPath}"[^>]*>${nextTitle}</a>`),
      )
      expect(ending).toMatch(
        new RegExp(`<a[^>]*href="${startPath}"[^>]*>${start}</a>`),
      )
      expect(ending.match(/<a /g)).toHaveLength(2)
    },
  )

  test.each(['unknown', 'toString', 'POST-FILES'])(
    'answers 404 for the unknown guide %s',
    (slug) => {
      expect(() => load(slug, 'en')).toThrow(
        expect.objectContaining({ status: 404 }),
      )
    },
  )

  test('one route answers every guide, and the CLI reference keeps its own page', () => {
    const routes = discoveredRoutes()
    const guideRoutes = pages.map(([slug, locale]) => {
      const { ids, params } = resolveRoute(routes, pagePath(slug, locale))
      expect(params.slug).toBe(slug)
      return ids?.at(-1)
    })
    const cli = resolveRoute(routes, '/ja/guides/cli')

    expect(new Set(guideRoutes).size).toBe(1)
    expect(cli.resolved).toBe('/ja/guides/cli')
    expect(cli.params.slug).toBeUndefined()
  })
})

test.each([
  ['/guides/private-mobile-design-handoff', '/guides/post-files'],
  ['/ja/guides/private-mobile-design-handoff', '/ja/guides/post-files'],
])('%s permanently redirects to %s', (from, to) => {
  const { params, leafPath } = resolveRoute(discoveredRoutes(), from)
  const response = movedLoader({ params } as never)

  expect(leafPath).toBe('guides/private-mobile-design-handoff')
  expect(response.status).toBe(301)
  expect(response.headers.get('Location')).toBe(to)
})

test.each(GUIDES.map(({ slug }) => slug))(
  '%s shows only images that exist and match its locale',
  (slug) => {
    for (const locale of ['en', 'ja'] as const) {
      const { html } = load(slug, locale)
      for (const [, src] of html.matchAll(/<img[^>]* src="([^"]+)"/g)) {
        expect(src).toContain(`.${locale}.`)
        expect(
          existsSync(`${import.meta.dirname}/../../public${src}`),
          src,
        ).toBe(true)
      }
    }
  },
)

test.each(pages)('%s lists every section of its %s page', (slug, locale) => {
  const { html, toc } = load(slug, locale)
  expect(toc).toHaveLength(html.match(/<h2[ >]/g)?.length ?? 0)
  for (const { id } of toc) expect(html).toContain(`id="${id}"`)
  expect(new Set(toc.map(({ id }) => id)).size).toBe(toc.length)
})
