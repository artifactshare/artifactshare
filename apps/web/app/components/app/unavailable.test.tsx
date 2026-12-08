import { describe, expect, test } from 'vitest'
import { renderLocaleMarkup } from '~/test/locale-render'
import { Unavailable } from './unavailable'

describe('Unavailable for a missing file', () => {
  test.each([
    ['en', '/', 'We can&#x27;t find this file'],
    ['ja', '/ja', 'このファイルが見つかりません'],
  ] as const)(
    'sends a signed-out %s visitor home in their language',
    (locale, home, title) => {
      const html = renderLocaleMarkup(
        <Unavailable user={null} reason="missing" />,
        { locale, entries: ['/a/missing'] },
      )
      const back = (html.match(/<a[^>]*>[^<]*<\/a>/g) ?? []).find((anchor) =>
        anchor.includes(locale === 'ja' ? 'Artifact Share に戻る' : 'Back to'),
      )
      expect(back).toContain(`href="${home}"`)
      expect(html).toContain(title)
    },
  )
})
