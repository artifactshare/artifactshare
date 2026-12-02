import {
  ArtifactIdParamsSchema,
  ArtifactVersionsResponseSchema,
} from '@artifactshare/contract'
import { cliReadAuthority } from '~/lib/cli-authority-policy'
import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import { errorResponse, refusalResponse } from '~/lib/api-errors'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { authorizeAgentArtifactRead } from '~/modules/access'
import { getArtifactVersions } from '~/services/artifact/artifact-versions.server'
import { withDb } from '~/services/db.server'
import { recordBotRead } from '~/services/security/security-audit.server'
import type { Route } from './+types/api.cli.artifacts.$id.versions'
import { assertNever } from '~/lib/assert-never'

export const middleware = [requireUserApiWithBearerMiddleware]
export async function loader({ context, params, url }: Route.LoaderArgs) {
  const user = requireUser(context)
  const authority = cliReadAuthority(getCliAuthority(context))
  if (authority === 'denied') return cliScopeDeniedResponse()
  const parsed = ArtifactIdParamsSchema.safeParse(params)
  if (!parsed.success) return refusalResponse('artifact-not-found')
  return await withDb(async (db) => {
    const agentRead =
      authority !== null
        ? await authorizeAgentArtifactRead(db, user, authority, parsed.data.id)
        : null
    if (agentRead?.kind === 'missing-viewer')
      return new Response('Unauthorized', { status: 401 })
    if (agentRead?.kind === 'denied')
      return refusalResponse('artifact-not-found')
    const result = await getArtifactVersions(db, user, {
      id: parsed.data.id,
      ...(url.searchParams.has('cursor')
        ? { cursor: url.searchParams.get('cursor')! }
        : {}),
      ...(agentRead?.kind === 'authorized'
        ? { agentReadAuthorization: agentRead.authorization }
        : {}),
    })
    switch (result.kind) {
      case 'ok':
        recordBotRead(db, context, 'artifact.read', {
          type: 'shareable',
          id: parsed.data.id,
        })
        return Response.json(ArtifactVersionsResponseSchema.parse(result.data))
      case 'invalid-cursor':
        return errorResponse(
          'validation-failed',
          'Invalid versions cursor. Restart without --cursor.',
          400,
        )
      case 'not-found':
        return refusalResponse('artifact-not-found')
      default:
        return assertNever(result)
    }
  })
}
