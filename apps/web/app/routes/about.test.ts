import { renderToStaticMarkup } from 'react-dom/server'
import { createElement } from 'react'
import { describe, expect, test, vi } from 'vitest'
import { MemoryRouter } from 'react-router'
import { LocaleProvider } from '~/hooks/use-t'

import {
  AboutPage,
  aboutMeta,
  loader,
  meta as routeMeta,
} from './_public/($locale)/about'

vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>()
  return {
    ...actual,
    useFetcher: () => ({ formData: undefined, submit: () => {} }),
    useRouteLoaderData: () => ({ appTheme: 'system' }),
  }
})

describe('/about metadata', () => {
  test.each([
    [
      'en',
      'https://artifactshare.com/about',
      'https://artifactshare.com/ja/about',
    ],
    [
      'ja',
      'https://artifactshare.com/ja/about',
      'https://artifactshare.com/about',
    ],
  ] as const)(
    '%s exposes paired canonical metadata',
    (locale, canonical, enAlternate) => {
      const tags = aboutMeta(locale)
      expect(tags).toContainEqual({
        tagName: 'link',
        rel: 'canonical',
        href: canonical,
      })
      expect(tags).toContainEqual({
        tagName: 'link',
        rel: 'alternate',
        hrefLang: 'en',
        href: 'https://artifactshare.com/about',
      })
      expect(tags).toContainEqual({
        tagName: 'link',
        rel: 'alternate',
        hrefLang: 'ja',
        href: locale === 'ja' ? canonical : enAlternate,
      })
      expect(tags).toContainEqual({
        name: 'twitter:card',
        content: 'summary_large_image',
      })
      expect(tags).toContainEqual({
        property: 'og:image',
        content: 'https://artifactshare.com/og-image',
      })
    },
  )

  test('resolves both stable URL locales through the locale-aware route', () => {
    expect(loader({ params: {} } as never)).toEqual({ locale: 'en' })
    expect(loader({ params: { locale: 'ja' } } as never)).toEqual({
      locale: 'ja',
    })
  })

  test('route metadata uses the locale returned by its loader', () => {
    expect(routeMeta({ loaderData: { locale: 'en' } } as never)).toEqual(
      aboutMeta('en'),
    )
    expect(routeMeta({ loaderData: { locale: 'ja' } } as never)).toEqual(
      aboutMeta('ja'),
    )
  })
})

describe('AboutPage', () => {
  test.each([
    ['en', '/connect', '/start', '/guides', 'About Artifact Share'],
    ['ja', '/ja/connect', '/ja/start', '/ja/guides', 'Artifact Share について'],
  ] as const)(
    'links to the %s locale pages and renders its sections',
    (locale, connect, start, guides, heroTitle) => {
      const html = renderToStaticMarkup(
        createElement(LocaleProvider, {
          locale,
          children: createElement(
            MemoryRouter,
            null,
            createElement(AboutPage, { locale }),
          ),
        }),
      )

      expect(html).toContain(`href="${connect}"`)
      expect(html).toContain(`href="${start}"`)
      expect(html).toContain(`href="${guides}/what-is-artifact-share"`)
      expect(html.match(new RegExp(`href="${start}"`, 'g'))).toHaveLength(3)
      expect(html).toContain(`<h1>${heroTitle}</h1>`)
      expect(html).toContain('<h3')
    },
  )
})
