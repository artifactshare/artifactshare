import { GuideNextSteps } from '~/components/app/guide-next-steps'
import { GuideStaticPage } from '~/components/app/guide-static-page'
import { renderGuide } from '~/lib/guide-content.server'
import { guideMeta } from '~/lib/guide-meta'
import { resolveGuide } from '~/lib/guides'
import { resolvePublicRouteLocale } from '~/lib/public-route-locale'
import type { Route } from './+types/guides.$slug'

export function loader({ params }: Route.LoaderArgs) {
  const locale = resolvePublicRouteLocale(params.locale)
  const guide = resolveGuide(params.slug)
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
    >
      <GuideNextSteps next={guide.next} />
    </GuideStaticPage>
  )
}
