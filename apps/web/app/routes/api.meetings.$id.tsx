import { ArtifactIdParamsSchema } from '@artifactshare/contract'
import {
  errorResponse,
  methodNotAllowed,
  refusalResponse,
} from '~/lib/api-errors'
import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import { isFlagOn } from '~/lib/feature-flags.server'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { withDb } from '~/services/db.server'
import {
  MeetingInputSchema,
  saveMeeting,
} from '~/services/meeting/meetings.server'
import type { Route } from './+types/api.meetings.$id'

const MAX_BYTES_WITHIN_D1_ROW = 1_500_000

export const middleware = [requireUserApiWithBearerMiddleware]

export async function action({ request, context, params }: Route.ActionArgs) {
  if (request.method !== 'PUT') return methodNotAllowed()
  const user = requireUser(context)
  const authority = getCliAuthority(context)
  if (authority?.kind !== 'publisher') return cliScopeDeniedResponse()
  const id = ArtifactIdParamsSchema.safeParse(params)
  if (!id.success) return refusalResponse('artifact-not-found')
  if (!(await isFlagOn('meetings', { workspaceId: user.workspaceId })))
    return cliScopeDeniedResponse()
  const body = await request.blob()
  if (body.size > MAX_BYTES_WITHIN_D1_ROW)
    return errorResponse('file-too-large', 'The meeting is too long.', 413)
  const meeting = MeetingInputSchema.safeParse(
    await new Response(body).json().catch(() => null),
  )
  if (!meeting.success)
    return errorResponse('validation-failed', 'Invalid meeting.', 400)
  const saved = await withDb((db) =>
    saveMeeting(db, user.id, authority, id.data.id, meeting.data),
  )
  return saved
    ? Response.json({ id: id.data.id })
    : refusalResponse('artifact-not-found')
}
