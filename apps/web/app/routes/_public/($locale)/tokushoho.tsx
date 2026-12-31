import type { TrustedHtml } from '@artifactshare/viewer-kit/trusted-html'
import { GuideStaticPage } from '~/components/app/guide-static-page'
import type { GuideTocItem } from '~/components/app/guide-toc'
import { type Locale } from '~/i18n/messages'
import { guideToc } from '~/lib/guide-content.server'
import { APEX_HOST } from '~/lib/hosts'
import { resolvePublicRouteLocale } from '~/lib/public-route-locale'
import { socialMeta } from '~/lib/social-meta'
import { tokushohoHtml } from '~/services/legal-content.server'
import type { Route } from './+types/tokushoho'
const EN_CANONICAL = `https://${APEX_HOST}/tokushoho`
const JA_CANONICAL = `https://${APEX_HOST}/ja/tokushoho`
const OG_IMAGE_URL = `https://${APEX_HOST}/og-image`

const TOKUSHOHO_META: Record<Locale, { title: string; description: string }> = {
  en: {
    title: 'Commercial Disclosure · Artifact Share',
    description:
      'Legally required disclosure under the Japanese Specified Commercial Transactions Act.',
  },
  ja: {
    title: '特定商取引法に基づく表記 · Artifact Share',
    description:
      '特定商取引法に基づく、有料プランの販売事業者、価格、支払い、解約の表示です。',
  },
}

export function tokushohoMeta(locale: Locale) {
  const m = TOKUSHOHO_META[locale]
  const canonical = locale === 'ja' ? JA_CANONICAL : EN_CANONICAL
  return [
    { title: m.title },
    { name: 'description', content: m.description },
    { tagName: 'link', rel: 'canonical', href: canonical },
    {
      tagName: 'link',
      rel: 'alternate',
      hrefLang: 'en',
      href: EN_CANONICAL,
    },
    {
      tagName: 'link',
      rel: 'alternate',
      hrefLang: 'ja',
      href: JA_CANONICAL,
    },
    {
      tagName: 'link',
      rel: 'alternate',
      hrefLang: 'x-default',
      href: EN_CANONICAL,
    },
    ...socialMeta({
      title: m.title,
      description: m.description,
      url: canonical,
      image: OG_IMAGE_URL,
    }),
  ]
}

export function loader({ params }: Route.LoaderArgs) {
  const locale = resolvePublicRouteLocale(params.locale)
  const html = tokushohoHtml(locale)
  return { html, locale, toc: guideToc(html) }
}

export function meta({ loaderData }: Route.MetaArgs) {
  return tokushohoMeta(loaderData?.locale ?? 'en')
}

export function TokushohoPage({
  html,
  locale,
  toc,
}: {
  html: TrustedHtml
  locale: Locale
  toc: GuideTocItem[]
}) {
  return <GuideStaticPage html={html} locale={locale} toc={toc} stackTables />
}

export default function TokushohoRoute({ loaderData }: Route.ComponentProps) {
  return (
    <TokushohoPage
      html={loaderData.html}
      locale={loaderData.locale}
      toc={loaderData.toc}
    />
  )
}
