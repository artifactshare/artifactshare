import { redirect } from 'react-router'
import { isFlagOn } from '~/lib/feature-flags.server'
import { EARLY_ACCESS_PATH } from '~/lib/skill-early-access'
import { userContext } from '~/middleware/context'
import type { Route } from './+types/skills.use'

export async function loader({ context }: Route.LoaderArgs) {
  const user = context.get(userContext)
  const canUseSkills =
    user?.kind === 'human' &&
    (await isFlagOn('skills', { workspaceId: user.workspaceId }))
  return redirect(canUseSkills ? '/settings/skills' : EARLY_ACCESS_PATH)
}
