import { z } from 'zod'
import { errorResponse } from '~/lib/api-errors'
import { mcpAccessSchema } from '~/lib/mcp-connection'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { mcpAccess, setMcpAccess } from '~/services/mcp/connections.server'
import type { Route } from './+types/api.mcp.connection-access'

export const middleware = [requireUserApiMiddleware]

const bodySchema = z.object({
  clientId: z.string().min(1),
  access: mcpAccessSchema,
})

export async function loader({ url, context }: Route.LoaderArgs) {
  const user = requireUser(context)
  const clientId = url.searchParams.get('client_id')
  if (!clientId)
    return errorResponse('invalid-request', 'Invalid request.', 400)
  return Response.json(
    { access: await mcpAccess(createDb(), user.id, clientId) },
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}

export async function action({ request, context }: Route.ActionArgs) {
  const user = requireUser(context)
  const body = bodySchema.safeParse(await request.json().catch(() => null))
  if (!body.success)
    return errorResponse('invalid-request', 'Invalid request.', 400)
  const { clientId, access } = body.data
  if (!(await setMcpAccess(createDb(), user.id, clientId, access)))
    return errorResponse('not-found', 'App not found.', 404)
  return new Response(null, { status: 204 })
}
