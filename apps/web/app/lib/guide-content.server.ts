import type { Locale } from '~/i18n/messages'
import type { GuideSlug } from '~/lib/guides'
import { renderPageMarkdown } from '~/lib/markdown-renderer.server'

const SOURCES = import.meta.glob<string>('../guides/*.md', {
  query: '?raw',
  eager: true,
  import: 'default',
})

function guideSource(slug: GuideSlug, locale: Locale): string {
  const source = SOURCES[`../guides/${slug}.${locale}.md`]
  if (source === undefined)
    throw new Error(`Missing guide: ${slug}.${locale}.md`)
  return source
}

export function renderGuide(slug: GuideSlug, locale: Locale) {
  return renderPageMarkdown(guideSource(slug, locale), locale)
}
