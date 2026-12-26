import { isFlagOn } from '~/lib/feature-flags.server'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import type { Route } from './+types/api.meetings'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function loader({ context }: Route.LoaderArgs) {
  const { workspaceId } = requireUser(context)
  return Response.json({ enabled: await isFlagOn('meetings', { workspaceId }) })
}
