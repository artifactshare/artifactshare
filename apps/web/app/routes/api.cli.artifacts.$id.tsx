import {
  allowsHumanCliMutation,
  cliReadAuthority,
} from '~/lib/cli-authority-policy'
import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import {
  CLI_STATIC_METADATA_HEADER,
  ArtifactDeleteResponseSchema,
  ArtifactIdParamsSchema,
  ArtifactIncludeSchema,
  ArtifactReadQueryParamsSchema,
  ArtifactReadQuerySchema,
  ArtifactGetResponseSchema,
  PublisherArtifactReadResponseSchema,
} from '@artifactshare/contract'
import {
  cliArtifactErrorResponse,
  errorResponse,
  refusalResponse,
  methodNotAllowed,
} from '~/lib/api-errors'
import {
  cliDeleteArtifactErrorResponse,
  deleteArtifactSuccessBody,
} from '~/services/project/project-actions-adapter.server'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { authorizeAgentArtifactRead } from '~/modules/access'
import {
  getCliArtifactReadback,
  getPublisherArtifactReadback,
  type ArtifactReadbackInclude,
} from '~/services/artifact/artifact-readback-service.server'
import { withDb } from '~/services/db.server'
import { recordBotRead } from '~/services/security/security-audit.server'
import { deleteShareable } from '~/services/shareable/shareable-delete.server'
import type { Route } from './+types/api.cli.artifacts.$id'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function loader({
  context,
  params,
  url,
  request,
}: Route.LoaderArgs) {
  const user = requireUser(context)
  const parsedParams = ArtifactIdParamsSchema.safeParse(params)
  if (!parsedParams.success) {
    return refusalResponse('artifact-not-found')
  }
  if (
    getCliAuthority(context)?.kind === 'publisher' &&
    url.searchParams.has('version_id')
  )
    return cliScopeDeniedResponse()
  const parsedQueryParams = ArtifactReadQueryParamsSchema.safeParse({
    version_id: url.searchParams.get('version_id') ?? undefined,
    offset: url.searchParams.get('offset') ?? undefined,
    include: url.searchParams.getAll('include'),
  })
  if (!parsedQueryParams.success) {
    if (
      parsedQueryParams.error.issues.some(
        (issue) => issue.path[0] === 'version_id',
      )
    )
      return errorResponse(
        'invalid-version-id',
        'Version id must not be empty.',
        400,
      )
    const hasOffsetError = parsedQueryParams.error.issues.some(
      (issue) => issue.path[0] === 'offset',
    )
    if (hasOffsetError) {
      return errorResponse(
        'invalid-offset',
        'Offset must be a non-negative integer.',
        400,
      )
    }
    return errorResponse(
      'invalid-include',
      'Include must be versions or comments.',
      400,
    )
  }
  const parsedQuery = ArtifactReadQuerySchema.safeParse({
    version_id: parsedQueryParams.data.version_id,
    offset:
      parsedQueryParams.data.offset === undefined
        ? undefined
        : Number(parsedQueryParams.data.offset),
    include: normalizeInclude(parsedQueryParams.data.include),
  })
  if (!parsedQuery.success) {
    return errorResponse(
      'invalid-offset',
      'Offset must be a non-negative integer.',
      400,
    )
  }
  const { id } = parsedParams.data
  const { offset, include, version_id } = parsedQuery.data

  return await withDb(async (db) => {
    const resolved = getCliAuthority(context)
    if (resolved?.kind === 'publisher') {
      if (url.searchParams.has('include')) return cliScopeDeniedResponse()
      const result = await getPublisherArtifactReadback(db, user, resolved, {
        id,
        baseUrl: url.origin,
        ...(url.searchParams.has('offset') ? { offset } : {}),
      })
      if (result.kind === 'ok')
        return Response.json(
          PublisherArtifactReadResponseSchema.parse(result.data),
        )
      if (result.kind === 'invalid-offset')
        return errorResponse(
          'invalid-offset',
          'Static-site readback has no source offset.',
          400,
        )
      return cliArtifactErrorResponse(
        result,
        'This artifact cannot be read as a single source file.',
      )
    }
    const authority = cliReadAuthority(resolved)
    if (authority === 'denied') return cliScopeDeniedResponse()
    const agentRead =
      authority !== null
        ? await authorizeAgentArtifactRead(db, user, authority, id)
        : null
    if (agentRead?.kind === 'missing-viewer') {
      return new Response('Unauthorized', { status: 401 })
    }
    if (agentRead?.kind === 'denied') {
      return refusalResponse('artifact-not-found')
    }
    const result = await getCliArtifactReadback(db, user, {
      ...(request.headers.get(CLI_STATIC_METADATA_HEADER) === '1'
        ? { allowStaticMetadata: true }
        : {}),
      id,
      baseUrl: url.origin,
      ...(url.searchParams.has('offset') ? { offset } : {}),
      include,
      version_id,
      includeSharedVersions: true,
      ...(agentRead?.kind === 'authorized'
        ? { agentReadAuthorization: agentRead.authorization }
        : {}),
    })
    if (result.kind === 'ok') {
      recordBotRead(db, context, 'artifact.read', { type: 'shareable', id })
      return Response.json(ArtifactGetResponseSchema.parse(result.data))
    }
    if (result.kind === 'invalid-offset')
      return errorResponse(
        'invalid-offset',
        'Static-site readback has no source offset.',
        400,
      )
    return cliArtifactErrorResponse(
      result,
      'This artifact cannot be read as a single source file.',
    )
  })
}

export async function action({ context, params, request }: Route.ActionArgs) {
  if (request.method !== 'DELETE') {
    return methodNotAllowed()
  }

  const user = requireUser(context)
  const authority = getCliAuthority(context)
  if (authority?.kind !== 'publisher' && !allowsHumanCliMutation(authority))
    return cliScopeDeniedResponse()
  const parsedParams = ArtifactIdParamsSchema.safeParse(params)
  if (!parsedParams.success) {
    return refusalResponse('artifact-not-found')
  }
  const { id } = parsedParams.data
  return await withDb(async (db) => {
    const result =
      authority?.kind === 'publisher'
        ? await deleteShareable(db, user, id, {
            publisherAuthority: authority,
          })
        : await deleteShareable(db, user, id)
    if (result.kind !== 'ok') return cliDeleteArtifactErrorResponse(result)
    return Response.json(
      ArtifactDeleteResponseSchema.parse(deleteArtifactSuccessBody(id)),
    )
  })
}

function normalizeInclude(
  values: string[] | undefined,
): ArtifactReadbackInclude[] {
  return [
    ...new Set(
      (values ?? []).flatMap((value) =>
        value
          .split(',')
          .map((item) => item.trim())
          .filter((item) => item.length > 0)
          .map((item) => ArtifactIncludeSchema.parse(item)),
      ),
    ),
  ]
}
