import { GuideStaticPage } from '~/components/app/guide-static-page'
import { renderGuide } from '~/lib/guide-content.server'
import { guideMeta } from '~/lib/guide-meta'
import { findGuide } from '~/lib/guides'
import { resolvePublicRouteLocale } from '~/lib/public-route-locale'
import type { Route } from './+types/guides.$slug'

export function loader({ params }: Route.LoaderArgs) {
  const locale = resolvePublicRouteLocale(params.locale)
  const guide = findGuide(params.slug)
  if (!guide) throw new Response('Not Found', { status: 404 })
  return { locale, guide, html: renderGuide(guide.slug, locale) }
}

export function meta({ loaderData }: Route.MetaArgs) {
  return loaderData ? guideMeta(loaderData.guide.slug, loaderData.locale) : []
}

export default function GuideRoute({ loaderData }: Route.ComponentProps) {
  const { guide, html, locale } = loaderData
  return (
    <GuideStaticPage
      html={html}
      locale={locale}
      verifiedDate={guide.verifiedDate}
    />
  )
}
