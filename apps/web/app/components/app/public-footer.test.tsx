import { describe, expect, test, vi } from 'vitest'
import { renderLocaleMarkup } from '~/test/locale-render'
import { PublicFooter } from './public-footer'
import { GithubLogoIcon } from '@phosphor-icons/react'
import { iconGlyph } from '~/test/icon-glyph'

vi.mock('@artifactshare/ui/brand-mark', () => ({ BrandMark: () => <span /> }))

vi.mock('react-router', async (importOriginal) => {
  const actual = await importOriginal<typeof import('react-router')>()
  return {
    ...actual,
    useFetcher: () => ({ formData: undefined, submit: vi.fn() }),
    useRouteLoaderData: () => ({ appTheme: 'system' }),
  }
})

describe('PublicFooter', () => {
  test.each([
    ['en', '/privacy', 'About Artifact Share', 'Operated by'],
    ['ja', '/ja/privacy', 'Artifact Share について', '運営:'],
  ] as const)(
    'renders complete locale links for %s',
    (locale, privacyHref, aboutLabel, operatedBy) => {
      const html = renderLocaleMarkup(<PublicFooter />, { locale })
      expect(html).toContain('data-slot="public-footer" data-variant="full"')
      expect(html).toContain(`href="${privacyHref}"`)
      for (const href of [
        '/connect',
        '/share-with-ai',
        '/pricing',
        '/updates',
        '/terms',
        '/tokushoho',
      ]) {
        expect(html).toContain(
          `href="${locale === 'ja' ? `/ja${href}` : href}"`,
        )
      }
      expect(html).toContain(`© ${new Date().getFullYear()} Artifact Share`)
      expect(html).toContain(
        `href="${locale === 'ja' ? '/ja/about' : '/about'}"`,
      )
      expect(html).toContain(aboutLabel)
      expect(html).toContain(operatedBy)
      expect(html).toContain(
        locale === 'ja' ? '株式会社TechTalk' : 'TechTalk, Inc.',
      )
      expect(html).toContain('href="https://www.techtalk.jp"')
      expect(html).toContain(
        'href="https://github.com/artifactshare/artifactshare"',
      )
      expect(html).toContain(iconGlyph(GithubLogoIcon))
      expect(html).toContain('target="_blank"')
      // A new tab must not hand the opener or the referrer to the other site.
      const external = html.match(
        /<a[^>]*href="https:\/\/www\.techtalk\.jp"[^>]*>/,
      )![0]
      expect(
        new Set(external.match(/rel="([^"]*)"/)![1]!.split(/\s+/)),
      ).toContain('noreferrer')
      expect(html).toMatch(
        locale === 'ja'
          ? /<a[^>]*aria-label="[^"]*"[^>]*href="\/ja"/
          : /<a[^>]*aria-label="[^"]*"[^>]*href="\/"/,
      )
      expect(html).toContain(
        locale === 'ja' ? '表示テーマ: システム設定' : 'Appearance: System',
      )
    },
  )

  test('minimal renders only legal links and copyright', () => {
    const html = renderLocaleMarkup(<PublicFooter variant="minimal" />, {
      locale: 'en',
    })
    expect(html).toContain('data-slot="public-footer" data-variant="minimal"')
    expect(html).not.toContain('href="/connect"')
    expect(html).not.toContain('href="/about"')
    expect(html).not.toContain(
      'href="https://github.com/artifactshare/artifactshare"',
    )
    expect(html).not.toContain('Operated by TechTalk, Inc.')
    for (const href of ['/privacy', '/terms', '/tokushoho'])
      expect(html).toContain(`href="${href}"`)
    expect(html).toContain(`© ${new Date().getFullYear()} Artifact Share`)
    expect(html).not.toContain('aria-label="Language"')
    expect(html).not.toContain('href="/ja"')
  })

  test.each([
    ['/', 'en', '/ja', 'English'],
    ['/ja', 'ja', '/', '日本語'],
  ] as const)(
    '%s full footer links to the other locale',
    (path, locale, otherHref, currentLabel) => {
      const html = renderLocaleMarkup(<PublicFooter />, {
        locale,
        entries: [path],
      })

      expect(html).toContain(`href="${otherHref}"`)
      expect(html).toContain(`aria-current="true">${currentLabel}</span>`)
    },
  )

  test('preserves query and hash when switching locale on a landing page', () => {
    const html = renderLocaleMarkup(<PublicFooter />, {
      locale: 'en',
      entries: ['/?utm_source=test#pricing'],
    })

    expect(html).toContain('href="/ja?utm_source=test#pricing"')
  })
})
