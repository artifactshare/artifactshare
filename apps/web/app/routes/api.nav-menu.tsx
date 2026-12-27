import type { NavMenuData } from '~/components/app/nav-menu'
import { methodNotAllowed } from '~/lib/api-errors'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { loadAppShell } from './_protected/+lib/app-shell.server'
import type { Route } from './+types/api.nav-menu'

export const middleware = [requireUserApiMiddleware]

export async function loader({ context }: Route.LoaderArgs) {
  const { joinedProjects, skills, meetings } = await loadAppShell(context)
  return Response.json({
    joinedProjects,
    skills,
    meetings,
  } satisfies NavMenuData)
}

export function action() {
  return methodNotAllowed()
}
