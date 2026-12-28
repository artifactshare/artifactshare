import { refusalResponse } from '~/lib/api-errors'
import { BULK_ACTION_LIMIT } from '~/lib/bulk-action-limit'
import type { MoveAudiencePreview } from '~/lib/move-audience-delta'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { previewMoveAudience } from '~/modules/organize'
import { createDb } from '~/services/db.server'
import type { Route } from './+types/api.shareables.move-audience'

export const middleware = [requireUserApiMiddleware]

export async function loader({ url, context }: Route.LoaderArgs) {
  const user = requireUser(context)
  const ids = url.searchParams.getAll('id')
  if (ids.length === 0 || ids.length > BULK_ACTION_LIMIT)
    return refusalResponse('artifact-not-found')
  const projectId = url.searchParams.get('project')
  const result = await previewMoveAudience(
    createDb(),
    user,
    ids,
    projectId ? { type: 'project', projectId } : { type: 'inbox' },
  )
  if (result.kind === 'invalid-destination')
    return refusalResponse('invalid-destination')
  const { kind: _kind, ...preview } = result
  return Response.json(preview satisfies MoveAudiencePreview)
}
