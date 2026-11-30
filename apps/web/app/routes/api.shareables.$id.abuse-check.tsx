import { env } from 'cloudflare:workers'
import { errorResponse } from '~/lib/api-errors'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { isWorkspaceAdminOnAnyPlan } from '~/services/access.server'
import { isWorkspaceAccessRevoked } from '~/modules/access'
import { createDb } from '~/services/db.server'
import { startLinkAbuseJudgment } from '~/services/link-abuse-signals.server'
import type { Route } from './+types/api.shareables.$id.abuse-check'
import { assertNever } from '~/lib/assert-never'

export const middleware = [requireUserApiMiddleware]

export function loader() {
  return errorResponse('method-not-allowed', 'Method not allowed.', 405)
}

export async function action({ request, params, context }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    return loader()
  }
  const user = requireUser(context)
  const db = createDb()
  const shareable = await db
    .selectFrom('shareables')
    .select(['owner_user_id', 'workspace_id', 'visibility'])
    .where('id', '=', params.id)
    .executeTakeFirst()
  const ownerRevoked =
    shareable?.owner_user_id === user.id &&
    (await isWorkspaceAccessRevoked(db, shareable.workspace_id, user.id))
  const authorized =
    shareable &&
    shareable.visibility === 'link' &&
    (shareable.owner_user_id === user.id
      ? !ownerRevoked
      : await isWorkspaceAdminOnAnyPlan(db, user, shareable.workspace_id))
  if (!authorized) {
    return errorResponse('not-found', 'Artifact not found.', 404)
  }

  const result = await startLinkAbuseJudgment(db, env, {
    shareableId: params.id,
    trigger: 'manual',
    detail: 'owner_requested',
  })
  switch (result.kind) {
    case 'started':
      return Response.json({ status: 'accepted' }, { status: 202 })
    case 'cooldown':
      return errorResponse('cooldown', 'Try again later.', 429, {
        headers: { 'Retry-After': String(result.retryAfterSeconds) },
      })
    case 'failed':
      return errorResponse(
        'service-unavailable',
        'The abuse review could not be started.',
        503,
      )
    default:
      return assertNever(result)
  }
}
