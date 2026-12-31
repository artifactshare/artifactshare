import type { TrustedHtml } from '@artifactshare/viewer-kit/trusted-html'
import { GuideStaticPage } from '~/components/app/guide-static-page'
import type { GuideTocItem } from '~/components/app/guide-toc'
import { type Locale } from '~/i18n/messages'
import { guideToc } from '~/lib/guide-content.server'
import { APEX_HOST } from '~/lib/hosts'
import { resolvePublicRouteLocale } from '~/lib/public-route-locale'
import { socialMeta } from '~/lib/social-meta'
import { privacyHtml } from '~/services/legal-content.server'
import type { Route } from './+types/privacy'
const EN_CANONICAL = `https://${APEX_HOST}/privacy`
const JA_CANONICAL = `https://${APEX_HOST}/ja/privacy`
const OG_IMAGE_URL = `https://${APEX_HOST}/og-image`

const PRIVACY_META: Record<Locale, { title: string; description: string }> = {
  en: {
    title: 'Privacy Policy · Artifact Share',
    description:
      'What information Artifact Share collects, how we use it, and how long we keep it.',
  },
  ja: {
    title: 'プライバシーポリシー · Artifact Share',
    description:
      'Artifact Share が集める情報、使う目的、保存する期間を説明します。',
  },
}

export function privacyMeta(locale: Locale) {
  const m = PRIVACY_META[locale]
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
  const html = privacyHtml(locale)
  return { html, locale, toc: guideToc(html) }
}

export function meta({ loaderData }: Route.MetaArgs) {
  return privacyMeta(loaderData?.locale ?? 'en')
}

export function PrivacyPage({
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

export default function PrivacyRoute({ loaderData }: Route.ComponentProps) {
  return (
    <PrivacyPage
      html={loaderData.html}
      locale={loaderData.locale}
      toc={loaderData.toc}
    />
  )
}
