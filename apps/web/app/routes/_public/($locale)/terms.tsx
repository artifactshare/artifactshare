import type { TrustedHtml } from '@artifactshare/viewer-kit/trusted-html'
import { GuideStaticPage } from '~/components/app/guide-static-page'
import type { GuideTocItem } from '~/components/app/guide-toc'
import { type Locale } from '~/i18n/messages'
import { guideToc } from '~/lib/guide-content.server'
import { APEX_HOST } from '~/lib/hosts'
import { resolvePublicRouteLocale } from '~/lib/public-route-locale'
import { socialMeta } from '~/lib/social-meta'
import { termsHtml } from '~/services/legal-content.server'
import type { Route } from './+types/terms'
const EN_CANONICAL = `https://${APEX_HOST}/terms`
const JA_CANONICAL = `https://${APEX_HOST}/ja/terms`
const OG_IMAGE_URL = `https://${APEX_HOST}/og-image`

const TERMS_META: Record<Locale, { title: string; description: string }> = {
  en: {
    title: 'Terms of Service · Artifact Share',
    description:
      'The terms for using Artifact Share: your files, what is not allowed, storage and deletion, and ending the service.',
  },
  ja: {
    title: '利用規約 · Artifact Share',
    description:
      'Artifact Share の利用規約です。ファイルの権利、禁止事項、保存と削除、サービスの終了について説明します。',
  },
}

export function termsMeta(locale: Locale) {
  const m = TERMS_META[locale]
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
  const html = termsHtml(locale)
  return { html, locale, toc: guideToc(html) }
}

export function meta({ loaderData }: Route.MetaArgs) {
  return termsMeta(loaderData?.locale ?? 'en')
}

export function TermsPage({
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

export default function TermsRoute({ loaderData }: Route.ComponentProps) {
  return (
    <TermsPage
      html={loaderData.html}
      locale={loaderData.locale}
      toc={loaderData.toc}
    />
  )
}
