import {
  ArtifactIdParamsSchema,
  CliMoveRequestSchema,
  CliMoveResponseSchema,
} from '@artifactshare/contract'
import { refusalResponse, methodNotAllowed } from '~/lib/api-errors'
import {
  moveDestinationFromWire,
  moveShareableContainer,
} from '~/modules/organize'
import {
  cliMoveErrorResponse,
  cliMoveSuccessBody,
} from '~/services/cli/shareable-settings-responses.server'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { withDb } from '~/services/db.server'
import type { Route } from './+types/api.cli.shareables.$id.move'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function action({ request, params, context }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    return methodNotAllowed()
  }
  const user = requireUser(context)
  const parsedParams = ArtifactIdParamsSchema.safeParse(params)
  if (!parsedParams.success) {
    return refusalResponse('artifact-not-found')
  }
  const body = await request.json().catch(() => null)
  const parsedBody = CliMoveRequestSchema.safeParse(body)
  if (!parsedBody.success) {
    return refusalResponse('invalid-destination')
  }
  const destination = moveDestinationFromWire(parsedBody.data.destination)

  const result = await withDb(
    async (db) =>
      await moveShareableContainer(
        db,
        user,
        parsedParams.data.id,
        destination,
        getCliAuthority(context),
        { keepVisibility: parsedBody.data.keep_visibility === true },
      ),
  )
  if (result.kind !== 'ok') {
    return cliMoveErrorResponse(result)
  }
  return Response.json(
    CliMoveResponseSchema.parse(
      cliMoveSuccessBody({
        requestUrl: request.url,
        shareableId: parsedParams.data.id,
        destination,
        result,
      }),
    ),
  )
}
