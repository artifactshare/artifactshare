import { Window } from 'happy-dom'
import { describe, expect, test, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { PricingPage } from '~/components/app/pricing-page'
import { pricingCheckoutHref } from '~/lib/pricing-checkout'
import { loader, meta } from './_public/($locale)/pricing'

vi.mock('~/components/app/public-footer', () => ({
  PublicFooter: ({ variant = 'full' }: { variant?: string }) => (
    <footer data-slot="public-footer" data-variant={variant} />
  ),
}))
vi.mock('react-router', async (importOriginal) => ({
  ...(await importOriginal<typeof import('react-router')>()),
  useLocation: () => ({ pathname: '/pricing', search: '', hash: '' }),
  useRouteLoaderData: () => ({ locale: 'en' }),
}))

describe('pricing checkout links', () => {
  test('sends anonymous Free users through sign-in', () => {
    expect(pricingCheckoutHref('free', 'month', 'jpy', false, 'en')).toBe(
      '/sign-in?next=/start',
    )
  })

  test('sends signed-in Free users directly home', () => {
    expect(pricingCheckoutHref('free', 'month', 'jpy', true, 'en')).toBe(
      '/start',
    )
    expect(pricingCheckoutHref('free', 'month', 'jpy', false, 'ja')).toBe(
      '/sign-in?next=/ja/start',
    )
    expect(pricingCheckoutHref('free', 'month', 'jpy', true, 'ja')).toBe(
      '/ja/start',
    )
  })

  test('opens protected paid-plan destinations directly', () => {
    expect(pricingCheckoutHref('plus', 'month', 'jpy', false, 'en')).toBe(
      '/settings/billing?plan=plus&interval=monthly&currency=jpy',
    )
    expect(pricingCheckoutHref('team', 'year', 'usd', true, 'ja')).toBe(
      '/settings/billing?plan=team&interval=yearly&currency=usd',
    )
  })
})

describe('pricing locale route', () => {
  test('keeps currency and authentication loader behavior for both locales', () => {
    const context = new Map()
    expect(
      loader({
        params: {},
        request: { cf: { country: 'JP' } },
        context,
      } as never),
    ).toEqual({ locale: 'en', currency: 'jpy', signedIn: false })
    expect(
      loader({
        params: { locale: 'ja' },
        request: { cf: { country: 'JP' } },
        context,
      } as never),
    ).toEqual({ locale: 'ja', currency: 'jpy', signedIn: false })
  })

  test('uses the loader locale for canonical and social metadata', () => {
    for (const locale of ['en', 'ja'] as const) {
      const tags = meta({ loaderData: { locale } } as never)
      const prefix = locale === 'ja' ? '/ja' : ''
      expect(tags).toContainEqual({
        tagName: 'link',
        rel: 'canonical',
        href: `https://artifactshare.com${prefix}/pricing`,
      })
      expect(tags).toContainEqual({
        property: 'og:url',
        content: `https://artifactshare.com${prefix}/pricing`,
      })
      expect(tags).toContainEqual({
        name: 'twitter:card',
        content: 'summary_large_image',
      })
    }
  })
})

test('pricing keeps all plan cards, Team recommendation, and checkout links', () => {
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <PricingPage locale="en" initialCurrency="usd" signedIn />
    </MemoryRouter>,
  )

  expect(html).toContain('data-slot="public-footer" data-variant="full"')
  expect(html).toContain('data-plan="free"')
  expect(html).toContain('data-plan="plus"')
  expect(html).toContain('data-plan="team"')
  // Team is the recommended plan, and it is the only one with a badge.
  const doc = new Window().document
  doc.body.innerHTML = html
  expect(
    doc.querySelector('[data-plan="team"] [data-slot="badge"]')?.textContent,
  ).not.toBe('')
  expect(doc.querySelectorAll('[data-slot="badge"]')).toHaveLength(1)
  expect(html).toContain(
    'href="/settings/billing?plan=plus&amp;interval=monthly&amp;currency=usd"',
  )
  expect(html).toContain(
    'href="/settings/billing?plan=team&amp;interval=monthly&amp;currency=usd"',
  )
})

test.each([
  ['en', '/guides', ['What it can and cannot do', 'Security and data']],
  ['ja', '/ja/guides', ['できること、できないこと', '安全性とデータの扱い']],
] as const)(
  '%s pricing links the introduction and security guides',
  (locale, guides, [intro, security]) => {
    const html = renderToStaticMarkup(
      <MemoryRouter>
        <PricingPage locale={locale} initialCurrency="usd" signedIn={false} />
      </MemoryRouter>,
    )

    const doc = new Window().document
    doc.body.innerHTML = html
    expect(
      doc.querySelector(`a[href="${guides}/what-is-artifact-share"]`)
        ?.textContent,
    ).toBe(intro)
    expect(doc.querySelector(`a[href="${guides}/security"]`)?.textContent).toBe(
      security,
    )
  },
)

test('pricing uses the shared public header with Pricing as the current page', () => {
  const html = renderToStaticMarkup(
    <MemoryRouter>
      <PricingPage locale="en" initialCurrency="usd" signedIn={false} />
    </MemoryRouter>,
  )
  const header = html.match(/<header[\s\S]*?<\/header>/)?.[0]

  expect(header).toBeDefined()
  expect(header?.match(/href="\/share-with-ai"/g)).toHaveLength(1)
  expect(header).toContain('href="/sign-in"')
  expect(header).toMatch(
    /href="\/pricing" aria-current="page"|aria-current="page"[^>]*href="\/pricing"/,
  )
})
