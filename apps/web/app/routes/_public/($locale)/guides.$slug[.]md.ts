import { AGENT_SURFACE_HEADERS_MD } from '~/lib/agent-surface'
import { guideMarkdown } from '~/lib/guide-content.server'
import { resolveGuide } from '~/lib/guides'
import { resolvePublicRouteLocale } from '~/lib/public-route-locale'
import type { Route } from './+types/guides.$slug[.]md'

export function loader({ params }: Route.LoaderArgs) {
  const locale = resolvePublicRouteLocale(params.locale)
  return new Response(guideMarkdown(resolveGuide(params.slug), locale), {
    headers: AGENT_SURFACE_HEADERS_MD,
  })
}
