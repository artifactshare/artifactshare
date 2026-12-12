import type { Route } from './+types/_layout'
import { isFlagOn } from '~/lib/feature-flags.server'
import { requireUser } from '~/middleware/context'
import { loadSettingsShell } from './+lib/settings-request.server'
import { settingsShellShouldRevalidate } from './+lib/shell-revalidation'
import type { SettingsShellData } from '~/lib/team-management'
import { toUserInfo, type UserInfo } from '~/lib/user'
import SettingsLayout from './+components/settings-layout'

// The view lives in +components so development fixtures can render it without
// this module's server code. React Router passes loaderData only to a default
// export declared in the route module, so `export { default } from` would not.
export default SettingsLayout

export type SettingsLoaderData = SettingsShellData & {
  user: UserInfo
  skillsEnabled: boolean
}

export type SettingsLayoutContext = SettingsLoaderData & {
  externalResult?: string | null
}

export async function loader({
  context,
}: Route.LoaderArgs): Promise<SettingsLoaderData> {
  const user = requireUser(context)
  const [shell, skillsEnabled] = await Promise.all([
    loadSettingsShell(context),
    isFlagOn('skills', { workspaceId: user.workspaceId }),
  ])
  return { ...shell, user: toUserInfo(user), skillsEnabled }
}

export const shouldRevalidate = settingsShellShouldRevalidate
