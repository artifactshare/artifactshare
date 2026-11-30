import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import { allowsHumanCliMutation } from '~/lib/cli-authority-policy'
import {
  ResolveQuerySchema,
  ResolveResponseSchema,
} from '@artifactshare/contract'
import { resolveForClient } from '~/lib/cli-artifact-kinds'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { withDb } from '~/services/db.server'
import { resolveCliCandidates } from '~/services/cli/cli-resolve.server'
import type { Route } from './+types/api.cli.resolve'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function loader({ context, request }: Route.LoaderArgs) {
  const user = requireUser(context)
  if (!allowsHumanCliMutation(getCliAuthority(context)))
    return cliScopeDeniedResponse()
  const url = new URL(request.url)
  const parsedQuery = ResolveQuerySchema.safeParse({
    q: url.searchParams.get('q') ?? '',
  })
  if (!parsedQuery.success) {
    return Response.json(
      { error: { code: 'invalid-query', message: 'Query is required.' } },
      { status: 400 },
    )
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
