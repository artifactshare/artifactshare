import { renderPageMarkdown } from '~/lib/markdown-renderer.server'
import privacyEnMd from '~/legal/privacy.en.md?raw'
import privacyJaMd from '~/legal/privacy.ja.md?raw'
import termsEnMd from '~/legal/terms.en.md?raw'
import termsJaMd from '~/legal/terms.ja.md?raw'
import tokushohoEnMd from '~/legal/tokushoho.en.md?raw'
import tokushohoJaMd from '~/legal/tokushoho.ja.md?raw'
import type { TrustedHtml } from '@artifactshare/viewer-kit/trusted-html'
import type { Locale } from '~/i18n/messages'

interface LegalDoc {
  en: TrustedHtml
  ja: TrustedHtml
}

const PRIVACY: LegalDoc = {
  en: renderPageMarkdown(privacyEnMd, 'en'),
  ja: renderPageMarkdown(privacyJaMd, 'ja'),
}

const TERMS: LegalDoc = {
  en: renderPageMarkdown(termsEnMd, 'en'),
  ja: renderPageMarkdown(termsJaMd, 'ja'),
}

const TOKUSHOHO: LegalDoc = {
  en: renderPageMarkdown(tokushohoEnMd, 'en'),
  ja: renderPageMarkdown(tokushohoJaMd, 'ja'),
}

export function privacyHtml(locale: Locale): TrustedHtml {
  return PRIVACY[locale] ?? PRIVACY.en
}

export function termsHtml(locale: Locale): TrustedHtml {
  return TERMS[locale] ?? TERMS.en
}

export function tokushohoHtml(locale: Locale): TrustedHtml {
  return TOKUSHOHO[locale] ?? TOKUSHOHO.en
}
