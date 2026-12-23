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
})
