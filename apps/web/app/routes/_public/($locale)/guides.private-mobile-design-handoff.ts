import { redirect } from 'react-router'
import { guidePath } from '~/lib/guides'
import { resolvePublicRouteLocale } from '~/lib/public-route-locale'
import type { Route } from './+types/guides.private-mobile-design-handoff'

export function loader({ params }: Route.LoaderArgs) {
  const locale = resolvePublicRouteLocale(params.locale)
  return redirect(guidePath('post-files', locale), 301)
}
