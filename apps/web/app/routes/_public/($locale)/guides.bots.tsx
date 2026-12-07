import { GuideStaticPage } from '~/components/app/guide-static-page'
import { botsGuideMeta } from '~/lib/bots-guide-meta'
import { getBotsGuideContent } from '~/lib/bots-guide-content.server'
import { resolvePublicRouteLocale } from '~/lib/public-route-locale'
import type { Route } from './+types/guides.bots'

export function loader({ params }: Route.LoaderArgs) {
  return getBotsGuideContent(resolvePublicRouteLocale(params.locale))
}

export function meta({ loaderData }: Route.MetaArgs) {
  return botsGuideMeta(loaderData?.locale ?? 'en')
}

export default function BotsGuide({ loaderData }: Route.ComponentProps) {
  return <GuideStaticPage {...loaderData} path="/guides/bots" />
}
