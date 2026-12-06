import { errorResponse } from '~/lib/api-errors'
import {
  ResolveQuerySchema,
  ResolveResponseSchema,
} from '@artifactshare/contract'
import { resolveForClient } from '~/lib/cli-artifact-kinds'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { withDb } from '~/services/db.server'
import { resolveCliCandidates } from '~/services/cli/cli-resolve.server'
import type { Route } from './+types/api.cli.resolve'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function loader({ context, request }: Route.LoaderArgs) {
  const user = requireUser(context)
  const url = new URL(request.url)
  const parsedQuery = ResolveQuerySchema.safeParse({
    q: url.searchParams.get('q') ?? '',
  })
  if (!parsedQuery.success) {
    return errorResponse('invalid-query', 'Query is required.', 400)
  }

  return await withDb(async (db) =>
    Response.json(
      resolveForClient(
        ResolveResponseSchema.parse(
          await resolveCliCandidates(db, user, parsedQuery.data.q),
        ),
        request,
      ),
    ),
  )
}
