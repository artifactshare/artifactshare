import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { countReceivedAccessRequests } from '~/services/access-requests.server'
import type { Route } from './+types/api.access-requests.count'
import { methodNotAllowed } from '~/lib/api-errors'

export const middleware = [requireUserApiMiddleware]

export type AccessRequestCountResponse = { count: number }

export async function loader({ context }: Route.LoaderArgs) {
  const user = requireUser(context)
  const db = createDb()
  return Response.json({
    count: await countReceivedAccessRequests(db, user),
  } satisfies AccessRequestCountResponse)
}

export function action() {
  return methodNotAllowed()
}
