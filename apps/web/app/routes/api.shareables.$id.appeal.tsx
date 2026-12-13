import {
  errorResponse,
  refusalResponse,
  methodNotAllowed,
} from '~/lib/api-errors'
import { readJsonBody } from '~/lib/json-body.server'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { linkAppealFormSchema } from '~/lib/link-appeal'
import { appealLinkSuspension } from '~/modules/sharing'
import type { Route } from './+types/api.shareables.$id.appeal'

export const middleware = [requireUserApiMiddleware]

export function loader() {
  return methodNotAllowed()
}

export async function action({ request, params, context }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    return methodNotAllowed()
  }
  const user = requireUser(context)
  const body = await readJsonBody(request, linkAppealFormSchema)
  if (!body) {
    return errorResponse('invalid-appeal', 'Write a short message.', 400)
  }
  const result = await appealLinkSuspension(createDb(), user, {
    shareableId: params.id,
    message: body.message,
  })
  switch (result.kind) {
    case 'appealed':
      return Response.json({ ok: true })
    case 'not-found':
      return refusalResponse('artifact-not-found')
    case 'forbidden':
      return refusalResponse('forbidden')
    case 'not-suspended':
      return errorResponse('not-suspended', 'This link is not paused.', 409)
    case 'cooldown':
      return errorResponse(
        'appeal-cooldown',
        'An appeal was sent recently; wait before sending another.',
        429,
        {
          details: { againAt: result.againAt },
          headers: { 'Retry-After': retryAfterSeconds(result.againAt) },
        },
      )
    default: {
      result satisfies never
      return errorResponse(
        'unexpected',
        `Unexpected outcome ${String(result)}.`,
        500,
      )
    }
  }
}

function retryAfterSeconds(againAt: string): string {
  return String(
    Math.max(1, Math.ceil((Date.parse(againAt) - Date.now()) / 1000)),
  )
}
