import type { AnchorHTMLAttributes, ReactNode } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, test, vi } from 'vitest'

import { LocaleProvider } from '~/hooks/use-t'
import { UpdatesDetailPage, UpdatesListPage } from './updates-page'

vi.mock('react-router', () => ({
  Link: ({
    children,
    to,
    ...props
  }: AnchorHTMLAttributes<HTMLAnchorElement> & {
    children: ReactNode
    to: string
  }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
  useLocation: () => ({ pathname: '/updates', search: '', hash: '' }),
  useFetcher: () => ({ formData: undefined, submit: vi.fn() }),
  useRouteLoaderData: () => ({ appTheme: 'system' }),
}))

import { trustedHtmlFixture } from '~/test/trusted-html'
const baseEntry = {
  slug: 'structured-details',
  title: 'Structured details',
  date: '2026-07-13',
  products: ['cli'] as const,
  kind: 'new' as const,
  summaryHtml: trustedHtmlFixture('<p>Summary</p>'),
  hasMore: false,
}

describe('Updates details links', () => {
  test('renders the resolved link in the list and omits it when absent', () => {
    const html = renderToStaticMarkup(
      <LocaleProvider locale="en">
        <UpdatesListPage
          locale="en"
          entries={[
            {
              ...baseEntry,
              products: [...baseEntry.products],
              detailsHref: '/guides/cli',
            },
            {
              ...baseEntry,
              slug: 'without-details',
              products: [...baseEntry.products],
            },
          ]}
        />
      </LocaleProvider>,
    )

    expect(html).toContain('href="/guides/cli"')
    expect(html).toContain('data-slot="public-footer"')
    expect(html.match(/View details/g)).toHaveLength(1)
  })

  test('renders the Japanese resolved link on the detail page', () => {
    const html = renderToStaticMarkup(
      <LocaleProvider locale="ja">
        <UpdatesDetailPage
          locale="ja"
          entry={{
            ...baseEntry,
            products: [...baseEntry.products],
            bodyHtml: trustedHtmlFixture('<p>本文</p>'),
            detailsHref: '/ja/guides/cli',
          }}
        />
      </LocaleProvider>,
    )

    expect(html).toContain('href="/ja/guides/cli"')
    expect(html).toContain('data-slot="public-footer"')
    expect(html).toContain('詳細を見る')
  })
})
