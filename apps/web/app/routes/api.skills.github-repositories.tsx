import { requireUserApiMiddleware } from '~/middleware/auth'
import { loadSkillRepositorySuggestions } from './_protected/+lib/skills.server'
import type { Route } from './+types/api.skills.github-repositories'

export const middleware = [requireUserApiMiddleware]

export async function loader({ context }: Route.LoaderArgs) {
  return Response.json(await loadSkillRepositorySuggestions(context), {
    headers: { 'Cache-Control': 'private, no-store' },
  })
}
