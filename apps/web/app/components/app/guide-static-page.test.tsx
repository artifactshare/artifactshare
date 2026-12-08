import { MemoryRouter } from 'react-router'
import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { describe, expect, test, vi } from 'vitest'
import { getPublicGuideVerifiedDate } from '~/lib/public-guide-freshness'
import { GuideStaticPage } from './guide-static-page'

vi.mock('~/components/app/guide-shell', () => ({
  GuideShell: ({ children }: { children: ReactNode }) => (
    <main>{children}</main>
  ),
  GuideProse: ({ children }: { children: ReactNode }) => (
    <article>{children}</article>
  ),
}))
vi.mock('~/components/app/guide-language-switcher', () => ({
  GuideLanguageSwitcher: () => null,
}))
vi.mock('~/components/app/public-footer', () => ({
  PublicFooter: ({ variant = 'full' }: { variant?: string }) => (
    <footer data-slot="public-footer" data-variant={variant} />
  ),
}))

import { trustedHtmlFixture } from '~/test/trusted-html'
describe('GuideStaticPage', () => {
  test('renders the full public footer', () => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <GuideStaticPage
          html={trustedHtmlFixture('<p>Privacy</p>')}
          locale="en"
          path="/privacy"
        />
      </MemoryRouter>,
    )
    expect(html).toContain('data-slot="public-footer" data-variant="full"')
  })

  test.each([
    ['/guides/workspace-owner', 'workspace-owner'],
    ['/guides/workspace-admin', 'workspace-admin'],
    ['/guides/link-sharing', 'link-sharing'],
    ['/guides/search', 'search'],
    ['/guides/bots', 'bots'],
  ] as const)(
    'renders the %s verified date immediately after its heading',
    (path, guide) => {
      const html = renderToStaticMarkup(
        <MemoryRouter>
          <GuideStaticPage
            html={trustedHtmlFixture('<h1>Guide</h1><p>Body</p>')}
            locale="en"
            path={path}
          />
        </MemoryRouter>,
      )
      const verified = html.indexOf(
        `Last verified: ${getPublicGuideVerifiedDate(guide)}`,
      )
      expect(verified).toBeGreaterThan(html.indexOf('</h1>'))
      expect(verified).toBeLessThan(html.indexOf('<p>Body'))
    },
  )

  test.each(['/privacy', '/terms', '/tokushoho'] as const)(
    'renders %s without a verified date',
    (path) => {
      const html = renderToStaticMarkup(
        <MemoryRouter>
          <GuideStaticPage
            html={trustedHtmlFixture('<h1>Legal</h1><p>Body</p>')}
            locale="en"
            path={path}
          />
        </MemoryRouter>,
      )
      expect(html).toContain('<p>Body</p>')
      expect(html).not.toContain('Last verified')
    },
  )
})
