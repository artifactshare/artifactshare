import { describe, expect, test } from 'vitest'
import { renderLocaleMarkup } from '~/test/locale-render'
import { EmptyState } from './empty-state'

describe('EmptyState', () => {
  test.each([
    ['en', '/connect', '/about', '/start'],
    ['ja', '/ja/connect', '/ja/about', '/ja/start'],
  ] as const)(
    'renders files guidance and locale links for %s',
    (locale, connect, about, start) => {
      const html = renderLocaleMarkup(<EmptyState />, { locale })
      expect(html).toContain(locale === 'ja' ? 'アップロード' : 'Upload')
      expect(html).toContain(`href="${connect}"`)
      expect(html).toContain(`href="${about}"`)
      expect(html).toContain(`href="${start}"`)
      expect(html).toContain(
        locale === 'ja'
          ? 'Artifact Share でできることを確認し、ブラウザ・CLI・MCP の 3 つから始め方を選べます。'
          : 'Learn what Artifact Share does and choose how to get started in your browser, with the CLI, or via MCP.',
      )
      expect(html).toContain('flex-wrap')
    },
  )

  test('does not show files guidance in recent state', () => {
    const html = renderLocaleMarkup(<EmptyState variant="recent" />, {
      locale: 'en',
    })
    expect(html).toContain('Nothing viewed yet')
    expect(html).not.toContain('href="/connect"')
    expect(html).not.toContain('Upload')
  })

  test('keeps files guidance while hiding the upload action', () => {
    const html = renderLocaleMarkup(<EmptyState showUploadAction={false} />, {
      locale: 'en',
    })
    expect(html).not.toContain('>Upload<')
    expect(html).toContain('href="/connect"')
  })
})
