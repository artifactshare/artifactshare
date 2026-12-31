import { renderToStaticMarkup } from 'react-dom/server'
import type { ReactNode } from 'react'
import { describe, expect, test, vi } from 'vitest'
import { expectLocalePair } from '~/test/locale-documents'

const location = vi.hoisted(() => ({ hash: '' }))

vi.mock('~/hooks/use-location-hash', () => ({
  useLocationHash: () => location.hash,
}))

vi.mock('react-router', () => ({
  useLocation: () => ({ pathname: '/' }),
  useRouteLoaderData: () => undefined,
  Link: ({ children, to, ...props }: { children: ReactNode; to: string }) => (
    <a href={to} {...props}>
      {children}
    </a>
  ),
}))
vi.mock('~/components/app/guide-shell', () => ({
  GuideMain: ({ children }: { children: ReactNode }) => <main>{children}</main>,
  GuideShell: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
vi.mock('~/components/app/public-footer', () => ({
  PublicFooter: () => <footer />,
}))
vi.mock('~/components/app/copyable-code-block', () => ({
  CopyableCodeBlock: ({ children }: { children: ReactNode }) => (
    <pre>{children}</pre>
  ),
}))
vi.mock('~/components/app/connector-url-copy', () => ({
  ConnectorUrlCopy: ({ url }: { url: string }) => <code>{url}</code>,
}))
vi.mock('~/components/layout/inline', () => ({
  Inline: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))
vi.mock('~/components/layout/stack', () => ({
  Stack: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}))

import {
  ConnectPage,
  connectMeta,
  loader,
  meta as routeMeta,
} from './_public/($locale)/connect'

describe('/connect', () => {
  test('resolves both stable URL locales through the locale-aware route', () => {
    expect(loader({ params: {} } as never)).toEqual({ locale: 'en' })
    expect(loader({ params: { locale: 'ja' } } as never)).toEqual({
      locale: 'ja',
    })
  })

  test('publishes paired canonical and social metadata for each locale', () => {
    const en = connectMeta('en')
    const ja = connectMeta('ja')
    expect(en).toContainEqual({
      tagName: 'link',
      rel: 'canonical',
      href: 'https://artifactshare.com/connect',
    })
    expect(ja).toContainEqual({
      tagName: 'link',
      rel: 'canonical',
      href: 'https://artifactshare.com/ja/connect',
    })
    for (const tags of [en, ja]) {
      expect(tags).toContainEqual({
        tagName: 'link',
        rel: 'alternate',
        hrefLang: 'en',
        href: 'https://artifactshare.com/connect',
      })
      expect(tags).toContainEqual({
        tagName: 'link',
        rel: 'alternate',
        hrefLang: 'ja',
        href: 'https://artifactshare.com/ja/connect',
      })
      expect(tags).toContainEqual({
        property: 'og:image',
        content: expect.stringContaining('/connect/og-image'),
      })
      expect(tags).toContainEqual({
        name: 'twitter:card',
        content: 'summary_large_image',
      })
    }
  })

  test('route metadata uses the locale returned by its loader', () => {
    expect(routeMeta({ loaderData: { locale: 'en' } } as never)).toEqual(
      connectMeta('en'),
    )
    expect(routeMeta({ loaderData: { locale: 'ja' } } as never)).toEqual(
      connectMeta('ja'),
    )
  })

  test('states when the connection steps were last verified', () => {
    expect(renderToStaticMarkup(<ConnectPage locale="en" />)).toContain(
      'Last verified: 2026-07-18',
    )
    expect(renderToStaticMarkup(<ConnectPage locale="ja" />)).toContain(
      '最終確認日: 2026-07-18',
    )
  })

  test('renders the MCP endpoint and plan paths in each locale', () => {
    const en = renderToStaticMarkup(<ConnectPage locale="en" />)
    const ja = renderToStaticMarkup(<ConnectPage locale="ja" />)

    for (const html of [en, ja]) {
      expect(html).toContain('https://artifactshare.com/mcp')
      expect(html).toContain('<ul')
    }
    expectLocalePair(en, ja)
  })

  test.each(['', '#chatgpt'])('shows only the AI named by %j', (hash) => {
    location.hash = hash
    const html = renderToStaticMarkup(<ConnectPage locale="en" />)
    location.hash = ''

    const sections = [
      ...html.matchAll(/<section id="([^"]+)" class="([^"]+)"/g),
    ]
    const shown = sections
      .filter(([, , className]) => className?.split(' ').includes('block'))
      .map(([, id]) => `#${id}`)
    expect(shown).toEqual(hash ? [hash] : [])
    const chosen = [...html.matchAll(/<a href="([^"]+)" aria-current="true"/g)]
    expect(chosen.map(([, href]) => href)).toEqual(hash ? [hash] : [])
  })
})
