import { ArtifactIdSchema } from '@artifactshare/contract'
import { z } from 'zod'
import { errorResponse, methodNotAllowed } from '~/lib/api-errors'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import {
  skillReadErrorResponse,
  skillsDisabledResponse,
} from '~/services/skill/skill-responses.server'
import { bringInWaitingUpdate } from '~/services/skill/skill-source.server'
import type { Route } from './+types/api.skills.$id.waiting-update'

export const middleware = [requireUserApiMiddleware]

const BringInSchema = z.object({ commit: z.string().regex(/^[0-9a-f]{40}$/u) })

export function loader() {
  return methodNotAllowed()
}

export async function action({ request, params, context }: Route.ActionArgs) {
  if (request.method !== 'POST') return methodNotAllowed()
  const user = requireUser(context)
  const disabled = await skillsDisabledResponse(user.workspaceId)
  if (disabled) return disabled
  const id = ArtifactIdSchema.safeParse(params.id)
  const body = BringInSchema.safeParse(await request.json().catch(() => null))
  if (!id.success) return skillReadErrorResponse({ kind: 'not-found' })
  if (!body.success)
    return errorResponse(
      'invalid-request',
      'Send { commit } with the waiting commit.',
      400,
    )
  const result = await bringInWaitingUpdate(createDb(), user, {
    shareableId: id.data,
    commit: body.data.commit,
  })
  switch (result.kind) {
    case 'ok':
      return Response.json({ ok: true })
    case 'not-found':
      return skillReadErrorResponse({ kind: 'not-found' })
    case 'nothing-waiting':
      return errorResponse(
        'nothing-waiting',
        'That commit is no longer waiting. Reload the page to see the skill as it is now.',
        409,
      )
    case 'failed':
      return errorResponse('skill-source-unavailable', result.problem, 422)
  }
}
