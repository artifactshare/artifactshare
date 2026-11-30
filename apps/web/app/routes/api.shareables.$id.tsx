import { z } from 'zod'
import {
  errorResponse,
  rejectWorkspaceUnavailable,
  linkPublishRateLimitedResponse,
} from '~/lib/api-errors'
import { isOrgWorkspace } from '~/lib/user'
import { readJson } from '~/lib/json-body.server'
import { EDITABLE_VISIBILITIES } from '~/lib/shareable-types'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { updateShareableMetadata } from '~/services/shareable-settings.server'
import { deleteShareableAllowingProjectManager } from '~/services/shareable-delete.server'
import { assertNever } from '~/lib/assert-never'
import type { Route } from './+types/api.shareables.$id'

export const middleware = [requireUserApiMiddleware]

const PatchSchema = z
  .strictObject({
    link_expires_at: z.string().nullable().optional(),
    visibility: z.enum([...EDITABLE_VISIBILITIES]).optional(),
    titleOverride: z
      .string()
      .nullable()
      .transform((value) => value?.trim() || null)
      .refine((value) => value === null || value.length <= 200)
      .optional(),
  })
  .refine((body) => Object.keys(body).length > 0)

function patchBodyError(error: z.ZodError): Response {
  if (error.issues.some((issue) => issue.path.length === 0)) {
    return errorResponse('invalid-patch', 'Invalid patch body.', 400)
  }
  const [issue] = error.issues
  switch (issue?.path[0]) {
    case 'link_expires_at':
      return errorResponse(
        'link-expiry-invalid',
        'link_expires_at must be an RFC3339 UTC timestamp or null.',
        400,
      )
    case 'visibility':
      return errorResponse(
        'invalid-visibility',
        'Invalid visibility value.',
        400,
      )
    default:
      return issue?.code === 'custom'
        ? errorResponse('title-too-long', 'Title override is too long.', 400)
        : errorResponse(
            'invalid-title-override',
            'Invalid title override.',
            400,
          )
  }
}

export function action({ request, params, context }: Route.ActionArgs) {
  if (request.method === 'PATCH') return patchAction(request, params, context)
  if (request.method === 'DELETE') return deleteAction(params, context)
  return new Response('Method Not Allowed', { status: 405 })
}

async function patchAction(
  request: Request,
  params: Route.ActionArgs['params'],
  context: Route.ActionArgs['context'],
) {
  const user = requireUser(context)
  const parsed = PatchSchema.safeParse(await readJson(request))
  if (!parsed.success) return patchBodyError(parsed.error)
  const {
    visibility,
    link_expires_at: linkExpiresAt,
    titleOverride,
  } = parsed.data
  if (visibility !== undefined) {
    const unavailable = rejectWorkspaceUnavailable(
      visibility,
      isOrgWorkspace(user),
    )
    if (unavailable) return unavailable
  }

  const db = createDb()
  const result = await updateShareableMetadata(db, user, params.id, {
    visibility,
    linkExpiresAt,
    titleOverride,
  })
  if (result.kind === 'not-found') {
    return errorResponse('not-found', 'Shareable not found.', 404)
  }
  if (result.kind === 'link-sharing-disabled') {
    return errorResponse(
      'link-sharing-disabled',
      'Link sharing is disabled for this workspace.',
      403,
    )
  }
  if (result.kind === 'link-publish-rate-limited') {
    return linkPublishRateLimitedResponse(result)
  }
  if (result.kind === 'link-expiry-invalid') {
    return errorResponse(
      'link-expiry-invalid',
      'The link expiry is invalid for this workspace policy.',
      400,
    )
  }

  return Response.json({
    id: params.id,
    link_expires_at: result.linkExpiresAt ?? null,
    ...(visibility !== undefined ? { visibility } : {}),
    ...(titleOverride !== undefined ? { titleOverride } : {}),
  })
}

async function deleteAction(
  params: Route.ActionArgs['params'],
  context: Route.ActionArgs['context'],
) {
  const user = requireUser(context)
  const result = await deleteShareableAllowingProjectManager(
    createDb(),
    user,
    params.id,
  )
  switch (result.kind) {
    case 'ok':
      return new Response(null, { status: 204 })
    case 'not-found':
      return errorResponse('not-found', 'Shareable not found.', 404)
    case 'delete-failed':
      return errorResponse('delete-failed', 'Failed to delete file.', 502)
    default:
      return assertNever(result)
  }
}
