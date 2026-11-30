import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import {
  countReceivedAccessRequests,
  listReceivedAccessRequests,
  listSentAccessRequests,
  type ReceivedAccessRequest,
  type SentAccessRequest,
} from '~/services/access-requests.server'
import type { Route } from './+types/api.access-requests'
import { methodNotAllowed } from '~/lib/api-errors'

export const middleware = [requireUserApiMiddleware]

export type AccessRequestsResponse = {
  received: ReceivedAccessRequest[]
  sent: SentAccessRequest[]
  receivedPendingCount: number
}

export async function loader({ context, url }: Route.LoaderArgs) {
  const user = requireUser(context)
  const db = createDb()
  const requestedId = url.searchParams.get('request')
  const [received, sent, receivedPendingCount] = await Promise.all([
    listReceivedAccessRequests(db, user, requestedId),
    listSentAccessRequests(db, user.id),
    countReceivedAccessRequests(db, user),
  ])
  return Response.json({
    received,
    sent,
    receivedPendingCount,
  } satisfies AccessRequestsResponse)
}

export function action() {
  return methodNotAllowed()
}
