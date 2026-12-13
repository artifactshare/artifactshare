import { test, expect } from 'vitest'
import { MESSAGES, SUPPORTED_LOCALES } from '~/i18n/messages'
import { renderLocaleMarkup } from '~/test/locale-render'
import { ErrorBoundary } from './_layout'

test.each(SUPPORTED_LOCALES)(
  'shows a localized explanation and its recovery links in %s',
  (locale) => {
    for (const [status, key, links] of [
      [403, 'forbidden', ['href="/settings"']],
      [404, 'missing', ['href="/settings"']],
      [
        500,
        'unexpected',
        ['href="/settings/general?tab=name"', 'href="/settings"'],
      ],
    ] as const) {
      const html = renderLocaleMarkup(
        <ErrorBoundary
          error={{
            status,
            statusText: 'private',
            internal: false,
            data: 'private',
          }}
        />,
        { locale, entries: ['/settings/general?tab=name'] },
      )
      const title = MESSAGES[locale][`settings.error.${key}.title`]
      expect(html).toContain(`<title>${title} · Artifact Share</title>`)
      expect(html).toContain(
        MESSAGES[locale][`settings.error.${key}.description`],
      )
      expect(html).toContain(MESSAGES[locale]['settings.error.back'])
      expect(html.includes(MESSAGES[locale]['root.error.retry'])).toBe(
        status === 500,
      )
      expect(html.match(/href="[^"]+"/g)).toEqual(links)
      expect(html).not.toContain('private')
    }
  },
)
