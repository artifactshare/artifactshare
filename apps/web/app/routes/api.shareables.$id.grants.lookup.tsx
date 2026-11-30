import { z } from 'zod'
import { errorResponse } from '~/lib/api-errors'
import { readJsonBody } from '~/lib/json-body.server'
import { MAX_EMAILS_PER_REQUEST } from '~/lib/grant-emails'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import {
  lookupGrantUsers,
  type GrantLookupResult,
} from '~/services/shareable-sharing.server'
import type { Route } from './+types/api.shareables.$id.grants.lookup'

export const middleware = [requireUserApiMiddleware]

export type GrantLookupResponse = {
  entries: Extract<GrantLookupResult, { kind: 'ok' }>['entries']
}

const LookupSchema = z.object({
  emails: z.array(z.string()).max(MAX_EMAILS_PER_REQUEST),
})

export function loader() {
  return new Response('Method Not Allowed', { status: 405 })
}

export async function action({ request, params, context }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 })
  }

  const body = await readJsonBody(request, LookupSchema)
  if (!body) {
    return errorResponse('invalid-lookup-body', 'Invalid lookup body.', 400)
  }

  const user = requireUser(context)
  const result = await lookupGrantUsers(
    createDb(),
    user,
    params.id,
    body.emails,
  )
  if (result.kind === 'not-found') {
    return errorResponse('not-found', 'Shareable not found.', 404)
  }
  return Response.json({
    entries: result.entries,
  } satisfies GrantLookupResponse)
}
