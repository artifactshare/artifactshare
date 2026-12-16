import { redirect } from 'react-router'
import { withLang } from '~/lib/connect-link'
import { isFlagOn } from '~/lib/feature-flags.server'
import { getLocale } from '~/lib/i18n.server'
import { EARLY_ACCESS_PATH } from '~/lib/skill-early-access'
import { userContext } from '~/middleware/context'
import type { Route } from './+types/skills.use'

export async function loader({ request, context }: Route.LoaderArgs) {
  const user = context.get(userContext)
  const canUseSkills =
    user?.kind === 'human' &&
    (await isFlagOn('skills', { workspaceId: user.workspaceId }))
  if (canUseSkills) return redirect('/skills')
  return redirect(withLang(EARLY_ACCESS_PATH, getLocale(request, user?.locale)))
}
