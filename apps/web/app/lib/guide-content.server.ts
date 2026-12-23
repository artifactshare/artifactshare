import type { TrustedHtml } from '@artifactshare/viewer-kit/trusted-html'
import type { Locale } from '~/i18n/messages'
import {
  guideCopy,
  guideMarkdownPath,
  type Guide,
  type GuideSlug,
} from '~/lib/guides'
import { APEX_HOST } from '~/lib/hosts'
import { t } from '~/lib/i18n'
import { renderPageMarkdown } from '~/lib/markdown-renderer.server'

const ORIGIN = `https://${APEX_HOST}`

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

export function guideToc(html: TrustedHtml) {
  return [...html.matchAll(/<h2 id="([^"]+)">([^<]+)<\/h2>/g)].map(
    ([, id = '', label = '']) => ({ id, label }),
  )
}

export function guideMarkdown(
  { slug, next, verifiedDate }: Guide,
  locale: Locale,
): string {
  const verified = `${t(locale, 'guide.lastVerified')}: ${verifiedDate}`
  const nextUrl = `${ORIGIN}${guideMarkdownPath(next, locale)}`
  const body = guideSource(slug, locale)
    .trim()
    .replaceAll(/\]\((?=\/)/g, `](${ORIGIN}`)
    .replace(/^# .+$/m, (heading) => `${heading}\n\n${verified}`)
  return `${body}

---

${t(locale, 'guide.readNext')}: [${guideCopy(next, locale).title}](${nextUrl})
`
}
