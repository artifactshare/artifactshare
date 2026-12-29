import {
  ArtifactIdParamsSchema,
  PublisherDestinationRequestSchema,
  PublisherDestinationResponseSchema,
} from '@artifactshare/contract'
import {
  errorResponse,
  methodNotAllowed,
  refusalResponse,
} from '~/lib/api-errors'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { setPublisherArtifactDestination } from '~/modules/organize'
import { withDb } from '~/services/db.server'
import type { Route } from './+types/api.cli.shareables.$id.destination'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function action({ request, params, context }: Route.ActionArgs) {
  if (request.method !== 'PUT') return methodNotAllowed()
  const user = requireUser(context)
  const authority = getCliAuthority(context)
  if (authority?.kind !== 'publisher') return refusalResponse('forbidden')
  const target = ArtifactIdParamsSchema.safeParse(params)
  if (!target.success) return refusalResponse('artifact-not-found')
  const body = PublisherDestinationRequestSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!body.success)
    return errorResponse(
      'validation-failed',
      'Send project_id, a project id or null, and optionally notify.',
      400,
    )
  const { id } = target.data
  const result = await withDb((db) =>
    setPublisherArtifactDestination(
      db,
      user,
      authority,
      id,
      body.data.project_id,
      { slackNotify: body.data.notify !== false },
    ),
  )
  switch (result.kind) {
    case 'ok':
      return Response.json(
        PublisherDestinationResponseSchema.parse({
          id,
          project_id: result.projectId,
          visibility: result.visibility,
        }),
      )
    case 'not-found':
      return refusalResponse('artifact-not-found')
    case 'invalid-destination':
      return refusalResponse('invalid-destination')
    case 'shared-elsewhere':
      return errorResponse(
        'location-changed',
        'This file is shared somewhere this app may not change. Change it on its page.',
        409,
      )
  }
}
