import {
  renderMarkdownBody,
  type HeadingIdStrategy,
} from '@artifactshare/viewer-kit/markdown-renderer'
import { t, type Locale } from '~/lib/i18n'

export * from '@artifactshare/viewer-kit/markdown-renderer'

export function renderPageMarkdown(
  source: string,
  locale: Locale,
  options: { headingIds?: HeadingIdStrategy } = {},
) {
  return renderMarkdownBody(source, {
    ...options,
    codeCopy: {
      label: t(locale, 'guide.code.copy'),
      ariaLabel: t(locale, 'guide.code.copyAriaLabel'),
      copied: t(locale, 'guide.code.copied'),
      copiedAriaLabel: t(locale, 'guide.code.copied'),
    },
  })
}
