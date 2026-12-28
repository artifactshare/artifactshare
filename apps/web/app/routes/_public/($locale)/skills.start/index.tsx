import { env } from 'cloudflare:workers'
import { redirect } from 'react-router'
import { SkillsStartPage } from './+components/skills-start-page'
import { withLang } from '~/lib/connect-link'
import { isFlagKeyOn } from '~/lib/feature-flags.server'
import { t } from '~/lib/i18n'
import { pageTitle } from '~/lib/page-title'
import { resolvePublicRouteLocale } from '~/lib/public-route-locale'
import { EARLY_ACCESS_PATH } from '~/lib/skill-early-access'
import { userContext } from '~/middleware/context'
import type { Route } from './+types/index'

export async function loader({ params, context }: Route.LoaderArgs) {
  const locale = resolvePublicRouteLocale(params.locale)
  if (!(await isFlagKeyOn(env, 'skills', {})))
    throw redirect(withLang(EARLY_ACCESS_PATH, locale))
  if (context.get(userContext)) throw redirect('/skills')
  return { locale }
}

export function headers() {
  return { 'Cache-Control': 'private, no-store' }
}

export function meta({ params }: Route.MetaArgs) {
  const locale = resolvePublicRouteLocale(params.locale)
  return [
    ...pageTitle(t(locale, 'skillsStart.metaTitle')),
    { name: 'description', content: t(locale, 'skillsStart.lede') },
  ]
}

export default function SkillsStartRoute() {
  return <SkillsStartPage />
}
