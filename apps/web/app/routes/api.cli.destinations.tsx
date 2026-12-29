import { PublisherDestinationListResponseSchema } from '@artifactshare/contract'
import { refusalResponse } from '~/lib/api-errors'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { listPublisherDestinations } from '~/modules/organize'
import { withDb } from '~/services/db.server'
import type { Route } from './+types/api.cli.destinations'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function loader({ context, url }: Route.LoaderArgs) {
  const user = requireUser(context)
  const authority = getCliAuthority(context)
  if (authority?.kind !== 'publisher') return refusalResponse('forbidden')
  const clientId = authority.publisherClientId
  const destinations = await withDb((db) =>
    listPublisherDestinations(db, user, clientId),
  )
  const chooseUrl = new URL(
    `/destinations/${encodeURIComponent(clientId)}`,
    url.origin,
  )
  chooseUrl.searchParams.set('account', user.id)
  return Response.json(
    PublisherDestinationListResponseSchema.parse({
      choose_url: chooseUrl.href,
      destinations: destinations.map((destination) => ({
        project_id: destination.projectId,
        name: destination.name,
        base_visibility: destination.baseVisibility,
        has_guests: destination.hasGuests,
        slack_channel: destination.slackChannel,
        can_post: destination.canPost,
      })),
    }),
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}
