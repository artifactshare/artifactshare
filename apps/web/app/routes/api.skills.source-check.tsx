import { requireUserApiMiddleware } from '~/middleware/auth'
import { checkSkillSource } from './_protected/+lib/skills.server'
import type { Route } from './+types/api.skills.source-check'

export const middleware = [requireUserApiMiddleware]

export async function loader({ url, context }: Route.LoaderArgs) {
  return Response.json(
    await checkSkillSource(context, url.searchParams.get('source') ?? ''),
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}
