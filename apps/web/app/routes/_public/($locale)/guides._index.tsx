import { GuidesHubPage } from '~/components/app/guides-hub-page'
import { guidesHubMeta } from '~/lib/guides-hub-meta'
import { resolvePublicRouteLocale } from '~/lib/public-route-locale'
import type { Route } from './+types/guides._index'

export function loader({ params }: Route.LoaderArgs) {
  return { locale: resolvePublicRouteLocale(params.locale) }
}

export function meta({ loaderData }: Route.MetaArgs) {
  return guidesHubMeta(loaderData?.locale ?? 'en')
}

export default function GuidesHub({ loaderData }: Route.ComponentProps) {
  return <GuidesHubPage locale={loaderData.locale} />
}
