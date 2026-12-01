import { z } from 'zod'
import { searchNoStoreMiddleware } from '~/services/search/search-response.server'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { isSameOriginRequest } from '~/lib/same-origin-request'
import { readJsonBody } from '~/lib/json-body.server'
import { withDb } from '~/services/db.server'
import { recordSearchOpen } from '~/services/search/search-logs.server'
import type { Route } from './+types/api.search-logs.$id.opens'
export const middleware = [searchNoStoreMiddleware, requireUserApiMiddleware]
const OpenSchema = z.object({ receipt: z.string().max(1024) })
export async function action({ request, params, context }: Route.ActionArgs) {
  const actor = requireUser(context)
  const headers = { 'Cache-Control': 'private, no-store' }
  if (request.method !== 'POST')
    return new Response(null, { status: 405, headers })
  if (!isSameOriginRequest(request))
    return new Response(null, { status: 403, headers })
  const body = await readJsonBody(request, OpenSchema)
  if (!body)
    return Response.json(
      { error: { code: 'validation_error', fields: ['receipt'] } },
      { status: 400, headers },
    )
  const { receipt } = body
  const found = await withDb((db) =>
    recordSearchOpen(db, actor.id, params.id, receipt),
  )
  return new Response(null, { status: found ? 204 : 404, headers })
}
