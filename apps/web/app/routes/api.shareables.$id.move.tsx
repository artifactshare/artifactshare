import { CliDestinationSchema } from '@artifactshare/contract'
import { z } from 'zod'
import { errorResponse, refusalResponse } from '~/lib/api-errors'
import { readJsonBody } from '~/lib/json-body.server'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import {
  listMoveDestinations,
  moveDestinationFromWire,
  moveShareableContainer,
} from '~/services/shareable-move.server'
import type { Route } from './+types/api.shareables.$id.move'

export const middleware = [requireUserApiMiddleware]

export type MoveResponse = {
  kind: 'ok'
  containerId: string
  containerName: string
}

// compat: web pages loaded before the move dialog sent the CLI form send
// 'inbox' or a project id.
const LegacyDestinationSchema = z.union([
  z.literal('inbox').transform(() => 'home' as const),
  z
    .string()
    .min(1)
    .transform((project_id) => ({ project_id })),
])

const MoveRequestSchema = z.object({
  destination: z.union([CliDestinationSchema, LegacyDestinationSchema]),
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
    return new Response('Method Not Allowed', { status: 405 })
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
  )
  if (result.kind === 'not-found') {
    return refusalResponse('artifact-not-found')
  }
  if (result.kind === 'invalid-destination') {
    return refusalResponse('invalid-destination')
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
  } satisfies MoveResponse)
}
