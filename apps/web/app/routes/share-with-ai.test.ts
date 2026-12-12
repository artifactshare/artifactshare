import { MemoryRouter } from 'react-router'
import { renderToStaticMarkup } from 'react-dom/server'
import { createElement, type ReactNode } from 'react'
import { describe, expect, test, vi } from 'vitest'
import { loader, shareWithAiMeta } from './_public/($locale)/share-with-ai'
import { shareWithAiContent } from '~/lib/share-with-ai-content'
import { withLang } from '~/lib/connect-link'
import { expectLocalePair } from '~/test/locale-documents'

vi.mock('react-router', async () => {
  const actual =
    await vi.importActual<typeof import('react-router')>('react-router')
  return {
    ...actual,
    useRouteLoaderData: () => undefined,
    Link: ({ children, to, ...props }: { children: ReactNode; to: string }) =>
      createElement('a', { href: to, ...props }, children),
  }
})

vi.mock('~/components/app/guide-shell', () => ({
  GuideHomeLink: ({ homeLabel }: { homeLabel: string }) =>
    createElement('span', null, homeLabel),
  GuideMain: ({ children }: { children: ReactNode }) =>
    createElement('main', null, children),
  GuideProse: ({ children }: { children: ReactNode }) =>
    createElement('div', null, children),
  GuideShell: ({ children }: { children: ReactNode }) =>
    createElement('div', null, children),
  GuideTopbar: ({ children }: { children: ReactNode }) =>
    createElement('header', null, children),
}))

vi.mock('~/components/app/guide-toc', () => ({
  GuideRail: () => null,
  GuideTocMobile: () => null,
}))

vi.mock('~/components/app/public-footer', () => ({
  PublicFooter: () => createElement('footer'),
}))

vi.mock('~/components/app/copyable-code-block', () => ({
  CopyableCodeBlock: ({ code }: { code: string }) =>
    createElement('pre', null, code),
}))

import { ShareWithAiPage } from './_public/($locale)/share-with-ai'

describe('/share-with-ai route metadata', () => {
  test('uses language-specific canonical and hreflang links', () => {
    const en = shareWithAiMeta('en')
    const ja = shareWithAiMeta('ja')

    expect(en).toContainEqual({
      tagName: 'link',
      rel: 'canonical',
      href: 'https://artifactshare.com/share-with-ai',
    })
    expect(ja).toContainEqual({
      tagName: 'link',
      rel: 'canonical',
      href: 'https://artifactshare.com/ja/share-with-ai',
    })
    for (const tags of [en, ja]) {
      expect(tags).toContainEqual({
        tagName: 'link',
        rel: 'alternate',
        hrefLang: 'en',
        href: 'https://artifactshare.com/share-with-ai',
      })
      expect(tags).toContainEqual({
        tagName: 'link',
        rel: 'alternate',
        hrefLang: 'ja',
        href: 'https://artifactshare.com/ja/share-with-ai',
      })
      expect(tags).toContainEqual({
        tagName: 'link',
        rel: 'alternate',
        hrefLang: 'x-default',
        href: 'https://artifactshare.com/share-with-ai',
      })
    }
  })
})

describe('/share-with-ai locale-aware loader', () => {
  test('English loader returns en', () => {
    expect(loader({ params: {} } as never)).toEqual({ locale: 'en' })
  })

  test('Japanese loader returns ja', () => {
    expect(loader({ params: { locale: 'ja' } } as never)).toEqual({
      locale: 'ja',
    })
  })

  test('rejects unsupported locale segments', () => {
    expect(() => loader({ params: { locale: 'fr' } } as never)).toThrow(
      expect.objectContaining({ status: 404 }),
    )
  })
})

describe('share-with-ai content', () => {
  test('server-renders the task section without Slot errors', () => {
    const html = renderToStaticMarkup(
      createElement(
        MemoryRouter,
        null,
        createElement(ShareWithAiPage, { locale: 'en' }),
      ),
    )

    expect(html).toContain('<section')
    expect(html).toContain('aria-labelledby="share-with-ai-tasks-heading"')
    expect(html).toContain('data-toc-section=""')
  })

  test('serves each locale its own task copy', () => {
    expectLocalePair(
      shareWithAiContent('en').tasksIntro,
      shareWithAiContent('ja').tasksIntro,
    )
  })

  test('links to the CLI reference in each locale', () => {
    const enLink = shareWithAiContent('en').nextConnectLinks.find(
      (link) => link.path === '/guides/cli',
    )
    const jaLink = shareWithAiContent('ja').nextConnectLinks.find(
      (link) => link.path === '/guides/cli',
    )
    expect(enLink).toEqual(expect.objectContaining({ path: '/guides/cli' }))
    expect(jaLink).toEqual(expect.objectContaining({ path: '/guides/cli' }))
    expect(withLang(enLink!.path!, 'en')).toBe('/guides/cli')
    expect(withLang(jaLink!.path!, 'ja')).toBe('/ja/guides/cli')
    expect(shareWithAiContent('en').nextConnectLinks).toContainEqual(
      expect.objectContaining({ path: '/guides/link-sharing' }),
    )
    expect(shareWithAiContent('ja').nextConnectLinks).toContainEqual(
      expect.objectContaining({ path: '/guides/link-sharing' }),
    )
  })
})
