import { describe, expect, test } from 'vitest'
import { renderLocaleMarkup } from '~/test/locale-render'
import { trustedHtmlFixture } from '~/test/trusted-html'
import { GuideStaticPage } from './guide-static-page'

const html = trustedHtmlFixture('<h1>Page</h1><p>Body</p>')

describe('GuideStaticPage', () => {
  test('renders the full public footer', () => {
    expect(
      renderLocaleMarkup(<GuideStaticPage html={html} locale="en" />, {
        locale: 'en',
      }),
    ).toContain('data-slot="public-footer" data-variant="full"')
  })

  test.each([
    ['en', 'Last verified: 2026-07-18'],
    ['ja', '最終確認日: 2026-07-18'],
  ] as const)(
    'renders the %s verified date immediately after the heading',
    (locale, label) => {
      const page = renderLocaleMarkup(
        <GuideStaticPage
          html={html}
          locale={locale}
          verifiedDate="2026-07-18"
        />,
        { locale },
      )
      const verified = page.indexOf(label)
      expect(verified).toBeGreaterThan(page.indexOf('</h1>'))
      expect(verified).toBeLessThan(page.indexOf('<p>Body'))
    },
  )

  test('renders a page without a verified date', () => {
    const page = renderLocaleMarkup(
      <GuideStaticPage html={html} locale="en" />,
      { locale: 'en' },
    )
    expect(page).toContain('<p>Body</p>')
    expect(page).not.toContain('Last verified')
  })

  test('links to the hub and lists the sections when it has a table of contents', () => {
    const page = renderLocaleMarkup(
      <GuideStaticPage
        html={html}
        locale="ja"
        verifiedDate="2026-07-18"
        toc={[{ id: 'steps', label: '操作' }]}
      />,
      { locale: 'ja' },
    )
    expect(page).toContain('href="/ja/guides"')
    expect(page.match(/href="#steps"/g)).toHaveLength(2)
  })

  test('puts the sections list before the first section on a page that is not a guide', () => {
    const page = renderLocaleMarkup(
      <GuideStaticPage
        html={trustedHtmlFixture(
          '<h1>Policy</h1><p>Intro</p><h2 id="data">Data</h2>',
        )}
        locale="ja"
        toc={[{ id: 'data', label: 'Data' }]}
      />,
      { locale: 'ja' },
    )
    expect(page).not.toContain('最終確認日')
    expect(page.match(/href="#data"/g)).toHaveLength(2)
    const list = page.indexOf('href="#data"')
    expect(list).toBeGreaterThan(page.indexOf('<p>Intro'))
    expect(list).toBeLessThan(page.indexOf('<h2 id="data"'))
    // The page body links to the guides hub only from a guide.
    expect(page).not.toContain('class="m-0 mb-4 text-sm"')
  })

  test('stacks table rows on phones only when asked', () => {
    const render = (stackTables?: boolean) =>
      renderLocaleMarkup(
        <GuideStaticPage html={html} locale="ja" stackTables={stackTables} />,
        { locale: 'ja' },
      )
    expect(render(true)).toContain('max-sm:[&amp;_table]:block')
    expect(render()).not.toContain('max-sm:[&amp;_table]:block')
  })
})
