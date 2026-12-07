import { expect, test } from 'vitest'
import { expectLocalePair } from '~/test/locale-documents'
import { loader, meta } from './_public/($locale)/guides.bots'

test('serves each locale its own document', () => {
  const en = loader({ params: {} } as never)
  const ja = loader({ params: { locale: 'ja' } } as never)

  expect(en.locale).toBe('en')
  expect(ja.locale).toBe('ja')
  expectLocalePair(en.html, ja.html)
})

test('serves each locale the screenshots and diagram taken in that locale', () => {
  for (const locale of ['en', 'ja'] as const) {
    const { html } = loader({
      params: locale === 'ja' ? { locale } : {},
    } as never)
    for (const asset of [
      'relationships',
      'settings-bots',
      'project-bots-menu',
      'project-members-bot',
      'change-owner',
    ])
      expect(html, `${locale} ${asset}`).toContain(
        `/guides/bots/${asset}.${locale}.`,
      )
  }
})

test('publishes canonical and alternate locale metadata', () => {
  const expected = [
    {
      params: {},
      title: 'Bots and project roles',
      canonical: 'https://artifactshare.com/guides/bots',
    },
    {
      params: { locale: 'ja' },
      title: 'bot とプロジェクトのロール',
      canonical: 'https://artifactshare.com/ja/guides/bots',
    },
  ]

  for (const item of expected) {
    const tags = meta({
      loaderData: loader({ params: item.params } as never),
    } as never)
    expect(tags).toEqual(
      expect.arrayContaining([
        { title: item.title },
        expect.objectContaining({
          tagName: 'link',
          rel: 'canonical',
          href: item.canonical,
        }),
        expect.objectContaining({ hrefLang: 'en' }),
        expect.objectContaining({ hrefLang: 'ja' }),
        expect.objectContaining({ hrefLang: 'x-default' }),
      ]),
    )
  }
})
