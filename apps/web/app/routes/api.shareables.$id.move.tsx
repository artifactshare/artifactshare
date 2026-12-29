import { CliDestinationSchema } from '@artifactshare/contract'
import { z } from 'zod'
import {
  errorResponse,
  refusalResponse,
  methodNotAllowed,
} from '~/lib/api-errors'
import { readJsonBody } from '~/lib/json-body.server'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import {
  listMoveDestinations,
  moveDestinationFromWire,
  moveShareableContainer,
} from '~/modules/organize'
import type { MoveAudienceOutcome } from '~/lib/move-audience'
import type { Route } from './+types/api.shareables.$id.move'

export const middleware = [requireUserApiMiddleware]

export type MoveResponse = {
  kind: 'ok'
  containerId: string
  containerName: string
  audience: MoveAudienceOutcome
}

const MoveRequestSchema = z.object({
  destination: CliDestinationSchema,
  keep_visibility: z.boolean().optional(),
  slack_notify: z.boolean().optional(),
})

export async function loader({ params, context }: Route.LoaderArgs) {
  const user = requireUser(context)
  const result = await listMoveDestinations(createDb(), user, params.id)
  if (result.kind === 'not-found') {
    return refusalResponse('artifact-not-found')
  }
  return Response.json(result)
}

export async function action({ request, params, context }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    return methodNotAllowed()
  }
  const user = requireUser(context)
  const body = await readJsonBody(request, MoveRequestSchema)
  if (!body) {
    return refusalResponse('invalid-destination')
  }
  const destination = moveDestinationFromWire(body.destination)

  const result = await moveShareableContainer(
    createDb(),
    user,
    params.id,
    destination,
    null,
    {
      keepVisibility: body.keep_visibility === true,
      slackNotify: body.slack_notify,
    },
  )
  if (result.kind === 'not-found') {
    return refusalResponse('artifact-not-found')
  }
  if (result.kind === 'invalid-destination') {
    return refusalResponse('invalid-destination')
  }
  if (result.kind === 'audience-change-not-allowed') {
    return refusalResponse('audience-change-not-allowed')
  }
  if (result.kind === 'bot-home-unavailable') {
    return errorResponse(
      'bot-home-unavailable',
      'Bot-owned artifacts have no home destination.',
      400,
    )
  }
  return Response.json({
    kind: 'ok',
    containerId: result.containerId,
    containerName: result.containerName,
    audience: result.audience,
  } satisfies MoveResponse)
}
