import type { UrlTransform } from '@tanstack/markdown'
import { renderHtml } from '@tanstack/markdown/html'
import { parseMarkdown } from '@tanstack/markdown/parser'

import { escapeHtml } from './escape-html.js'
import type { TrustedHtml } from './trusted-html.js'
import { httpAutolinkExtension } from './markdown-autolink.js'
import { markdownDisclosureExtension } from './markdown-disclosure.js'
import {
  highlightTanStackCode,
  TANSTACK_HIGHLIGHT_CSS,
} from './tanstack-highlight.js'

const markdownExtensions = [markdownDisclosureExtension, httpAutolinkExtension]

const keepSpaces: UrlTransform = (url, _kind, defaultUrl) =>
  defaultUrl &&
  url
    .trim()
    .replace(/\p{Cc}+/gu, '')
    .replaceAll(' ', '%20')

export type HeadingIdStrategy = 'legacy' | 'unique'

export type CodeCopyLabels = {
  label: string
  ariaLabel: string
  copied: string
  copiedAriaLabel: string
}

export const CODE_COPY_LABELS = {
  en: {
    label: 'Copy',
    ariaLabel: 'Copy code',
    copied: 'Copied',
    copiedAriaLabel: 'Code copied',
  },
  ja: {
    label: 'コピー',
    ariaLabel: 'コードをコピー',
    copied: 'コピーしました',
    copiedAriaLabel: 'コードをコピーしました',
  },
} satisfies Record<'en' | 'ja', CodeCopyLabels>

export function renderMarkdownBody(
  source: string,
  options: { headingIds?: HeadingIdStrategy; codeCopy?: CodeCopyLabels } = {},
): TrustedHtml {
  const parsed = parseMarkdown(source, {
    allowHtml: true,
    extensions: markdownExtensions,
    urlTransform: keepSpaces,
    headingIds: uniqueHeadingId(options.headingIds === 'unique'),
  })
  return embedYouTube(
    highlightCode(
      renderHtml(parsed, {
        allowHtml: false,
        extensions: markdownExtensions,
      }),
      options.codeCopy ?? CODE_COPY_LABELS.en,
    ),
  ) as TrustedHtml
}

export function markdownImagePaths(
  source: string,
  documentPath: string,
): string[] {
  if (!source.includes('![')) return []
  const parsed = parseMarkdown(source, {
    allowHtml: true,
    extensions: markdownExtensions,
    urlTransform: keepSpaces,
  })
  const html = renderHtml(parsed, {
    allowHtml: false,
    extensions: markdownExtensions,
  })
  const base = new URL(encodeURI(documentPath), 'https://document.invalid')
  const paths = new Set<string>()
  for (const [, attributes] of html.matchAll(/<img\b([^>]*)>/g)) {
    const src = readAttribute(attributes ?? '', 'src')
    const url = src === null ? null : URL.parse(src, base)
    if (url?.origin !== base.origin) continue
    const path = decodedPath(url.pathname)
    if (path) paths.add(path)
  }
  return Array.from(paths)
}

function decodedPath(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return null
  }
}

function uniqueHeadingId(documentUnique: boolean) {
  const counts = new Map<string, number>()
  const used = new Set<string>()
  return (text: string) => {
    const base =
      text
        .normalize('NFKC')
        .toLowerCase()
        .replace(/[^\p{Letter}\p{Number}]+/gu, '-')
        .replace(/^-|-$/g, '') || 'section'
    let count = (counts.get(base) ?? 0) + 1
    let id = count === 1 ? base : `${base}-${count}`
    while (documentUnique && used.has(id)) id = `${base}-${++count}`
    counts.set(base, count)
    used.add(id)
    return id
  }
}

function highlightCode(html: string, copy: CodeCopyLabels): string {
  const highlighted = html.replace(
    /<pre([^>]*)><code(?: class="language-([^" ]+)")?>([\s\S]*?)<\/code><\/pre>/g,
    (
      original,
      attributes: string,
      matchedLanguage: string | undefined,
      encodedCode: string,
    ) => {
      const language = matchedLanguage ?? 'text'
      const title =
        readAttribute(attributes, 'data-code-title') ??
        readAttribute(attributes, 'data-filename')
      const label = title ?? language
      const renderedCode =
        language === 'mermaid'
          ? original
          : highlightTanStackCode(decodeHtml(encodedCode), language).html
      return `<figure class="md-code-block" data-lang="${escapeHtml(language)}"><figcaption class="md-code-toolbar" data-anchor-ignore><span class="md-code-label">${escapeHtml(label)}</span><button type="button" class="md-code-copy" data-code-copy data-anchor-ignore aria-label="${escapeHtml(copy.ariaLabel)}" data-copy-label="${escapeHtml(copy.label)}" data-copy-aria-label="${escapeHtml(copy.ariaLabel)}" data-copied-label="${escapeHtml(copy.copied)}" data-copied-aria-label="${escapeHtml(copy.copiedAriaLabel)}">${escapeHtml(copy.label)}</button></figcaption>${renderedCode}</figure>`
    },
  )
  return highlighted.replace(
    /<figure class="tm-code-frame"[^>]*><figcaption>[\s\S]*?<\/figcaption>(<figure class="md-code-block"[\s\S]*?<\/figure>)<\/figure>/g,
    '$1',
  )
}

function readAttribute(attributes: string, name: string) {
  const match = attributes.match(new RegExp(`\\s${name}="([^"]*)"`))
  return match?.[1] !== undefined ? decodeHtml(match[1]) : null
}

function decodeHtml(value: string) {
  return value
    .replaceAll('&lt;', '<')
    .replaceAll('&gt;', '>')
    .replaceAll('&quot;', '"')
    .replaceAll('&#96;', '`')
    .replace(/&#(?:3)9;|&#x27;/g, "'")
    .replaceAll('&amp;', '&')
}

function embedYouTube(html: string) {
  return html.replace(
    /<p><a href="(https:\/\/(?:www\.)?(?:youtube\.com\/watch\?v=|youtu\.be\/)([A-Za-z0-9_-]{11}))"[^>]*>\1<\/a><\/p>/g,
    (_match, _url: string, videoId: string) =>
      `<div class="md-video"><iframe src="https://www.youtube-nocookie.com/embed/${videoId}" title="YouTube video" sandbox="allow-scripts allow-same-origin" allow="encrypted-media; picture-in-picture; fullscreen" loading="lazy" referrerpolicy="strict-origin" allowfullscreen></iframe></div>`,
  )
}

export const MARKDOWN_HIGHLIGHT_CSS = TANSTACK_HIGHLIGHT_CSS
