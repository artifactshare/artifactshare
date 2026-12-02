import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import { cliReadAuthority } from '~/lib/cli-authority-policy'
import { DownloadFileParamsSchema } from '@artifactshare/contract'
import {
  cliArtifactErrorResponse,
  errorResponse,
  refusalResponse,
} from '~/lib/api-errors'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { authorizeAgentArtifactRead } from '~/modules/access'
import { getCliDownloadFile } from '~/services/cli/cli-download.server'
import { withDb } from '~/services/db.server'
import { recordBotRead } from '~/services/security/security-audit.server'
import type { Route } from './+types/api.cli.artifacts.$id.download.$'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function loader({ context, params }: Route.LoaderArgs) {
  const user = requireUser(context)
  const parsedParams = DownloadFileParamsSchema.safeParse(params)
  if (!parsedParams.success) {
    return refusalResponse('artifact-not-found')
  }
  const { id, '*': path } = parsedParams.data
  const filePath = `/${path}`
  return await withDb(async (db) => {
    const authority = cliReadAuthority(getCliAuthority(context))
    if (authority === 'denied') return cliScopeDeniedResponse()
    const agentRead =
      authority !== null
        ? await authorizeAgentArtifactRead(db, user, authority, id)
        : null
    if (agentRead?.kind === 'missing-viewer') {
      return new Response('Unauthorized', { status: 401 })
    }
    if (agentRead?.kind === 'denied') {
      return new Response('Not Found', { status: 404 })
    }
    const result = await getCliDownloadFile(db, user, {
      id,
      path: filePath,
      ...(agentRead?.kind === 'authorized'
        ? { agentReadAuthorization: agentRead.authorization }
        : {}),
    })
    if (result.kind === 'ok') {
      if (!result.object.body) {
        return errorResponse(
          'source-unavailable',
          'Artifact source is unavailable.',
          409,
        )
      }
      recordBotRead(db, context, 'artifact.read', { type: 'shareable', id })
      return new Response(result.object.body, {
        headers: {
          'content-type': result.file.content_type,
          'content-length': String(result.object.size),
          'content-disposition': 'attachment',
          'x-content-type-options': 'nosniff',
          'cache-control': 'private, no-store',
          'content-security-policy':
            "default-src 'none'; frame-ancestors 'none'; form-action 'none'",
        },
      })
    }
    return cliArtifactErrorResponse(
      result,
      'This artifact kind cannot be downloaded yet.',
    )
  })
}
