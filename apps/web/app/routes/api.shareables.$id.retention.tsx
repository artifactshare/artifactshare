import { ArtifactIdParamsSchema } from '@artifactshare/contract'
import { z } from 'zod'
import { readJsonBody } from '~/lib/json-body.server'
import { isSameOriginRequest } from '~/lib/same-origin-request'
import { errorResponse } from '~/lib/api-errors'
import { allowsHumanCliMutation } from '~/lib/cli-authority-policy'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { withDb } from '~/services/db.server'
import {
  previewRetention,
  saveRetention,
} from '~/services/retention-settings.server'
import type { Route } from './+types/api.shareables.$id.retention'

export const middleware = [requireUserApiMiddleware]

export type RetentionResponse =
  | ({ kind: 'preview' } & NonNullable<
      Awaited<ReturnType<typeof previewRetention>>
    >)
  | ({ kind: 'saved' } & NonNullable<Awaited<ReturnType<typeof saveRetention>>>)

const RetentionRequestSchema = z.strictObject({
  operation: z.enum(['preview', 'save']),
  retain_versions: z.number().int().min(1).nullable(),
  snapshot: z.string().optional(),
})

export async function action({ request, params, context }: Route.ActionArgs) {
  if (request.method !== 'POST')
    return new Response('Method Not Allowed', { status: 405 })
  if (!isSameOriginRequest(request))
    return errorResponse('forbidden', 'Same-origin request required.', 403)
  if (
    request.headers.get('Content-Type')?.split(';')[0].trim().toLowerCase() !==
    'application/json'
  )
    return errorResponse(
      'validation-failed',
      'JSON content type required.',
      415,
    )
  const user = requireUser(context)
  if (!allowsHumanCliMutation(getCliAuthority(context)))
    return errorResponse('forbidden', 'Owner access required.', 403)
  const id = ArtifactIdParamsSchema.safeParse(params)
  if (!id.success) return errorResponse('not-found', 'File not found.', 404)
  const body = await readJsonBody(request, RetentionRequestSchema)
  if (!body) {
    return errorResponse(
      'validation-failed',
      'Invalid retention settings.',
      400,
    )
  }
  const proposed = body.retain_versions
  return withDb(async (db) => {
    const preview = await previewRetention(db, id.data.id, user.id, proposed)
    if (!preview)
      return errorResponse('forbidden', 'Owner access required.', 403)
    const response = (value: RetentionResponse, status = 200) =>
      Response.json(value, {
        status,
        headers: { 'Cache-Control': 'private, no-store' },
      })
    if (body.operation === 'preview')
      return response({ kind: 'preview', ...preview })
    if (
      (preview.count > 0 && body.snapshot !== preview.snapshot) ||
      (body.snapshot !== undefined && body.snapshot !== preview.snapshot)
    ) {
      return response({ kind: 'preview', ...preview }, 409)
    }
    const result = await saveRetention(
      db,
      id.data.id,
      user.id,
      proposed,
      preview.snapshot,
    )
    if (result) return response({ kind: 'saved', ...result })
    const fresh = await previewRetention(db, id.data.id, user.id, proposed)
    return fresh
      ? response({ kind: 'preview', ...fresh }, 409)
      : errorResponse('forbidden', 'Owner access required.', 403)
  })
}
