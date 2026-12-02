import { workspaceSearchIndexes } from '~/services/search-index/indexes.server'
import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import { cliReadAuthority } from '~/lib/cli-authority-policy'
import {
  ArtifactsListQuerySchema,
  ArtifactsListResponseSchema,
} from '@artifactshare/contract'
import { errorResponse } from '~/lib/api-errors'
import { artifactsListForClient } from '~/lib/cli-artifact-kinds'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import {
  isArtifactsSearch,
  searchCliArtifacts,
  listAgentReadableArtifacts,
  listCliArtifacts,
} from '~/services/cli/cli-artifacts.server'
import { withDb } from '~/services/db.server'
import {
  recordBotRead,
  type BotReadAuditSubject,
} from '~/services/security/security-audit.server'
import { assertNever } from '~/lib/assert-never'
import type { Route } from './+types/api.cli.artifacts'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function loader({ context, request }: Route.LoaderArgs) {
  const user = requireUser(context)
  const url = new URL(request.url)
  const queryParams = ArtifactsListQuerySchema.safeParse({
    ...Object.fromEntries(
      ['q', 'date_field', 'days', 'from', 'to'].map((key) => [
        key,
        url.searchParams.get(key) ?? undefined,
      ]),
    ),
    owner_user_ids: url.searchParams.has('owner_user_ids')
      ? url.searchParams.getAll('owner_user_ids')
      : undefined,
    project_id: url.searchParams.get('project_id') ?? undefined,
    query: url.searchParams.get('query')?.trim() || undefined,
    cursor: url.searchParams.get('cursor') ?? undefined,
  })
  if (
    !queryParams.success ||
    (url.searchParams.has('query') && isArtifactsSearch(queryParams.data))
  ) {
    return errorResponse(
      'validation_failed',
      'Invalid artifact list query. Use q for body search or query for titles, not both; check owner and period filters.',
      400,
    )
  }
  const { project_id: projectId, query, cursor } = queryParams.data
  const resolved = getCliAuthority(context)
  if (resolved?.kind === 'bridge' || resolved?.kind === 'bootstrap')
    return cliScopeDeniedResponse()
  const authority = cliReadAuthority(resolved)
  if (authority === 'denied') return cliScopeDeniedResponse()
  const auditSubject: BotReadAuditSubject = projectId
    ? { type: 'project', id: projectId }
    : { type: 'workspace', id: user.workspaceId }

  return await withDb(async (db) => {
    if (isArtifactsSearch(queryParams.data)) {
      const result = await searchCliArtifacts(
        db,
        workspaceSearchIndexes(),
        user,
        {
          ...queryParams.data,
          baseUrl: url.origin,
          source: 'cli',
          authority: authority ?? undefined,
          includeVersionSummaries: true,
        },
      )
      switch (result.kind) {
        case 'daily-limit':
          return Response.json(
            { error: result.limit.error },
            { status: 429, headers: result.limit.headers },
          )
        case 'capacity-exceeded':
          return errorResponse(
            'search_capacity_exceeded',
            'Search capacity exceeded. Narrow the query or filters and search again.',
            503,
          )
        case 'invalid-project':
        case 'invalid-cursor':
        case 'invalid-input':
          return errorResponse(
            'validation_failed',
            'Invalid search filters or cursor. Restart the search without cursor.',
            400,
          )
        case 'ok':
          recordBotRead(db, context, 'artifact.search', auditSubject)
          return Response.json(
            artifactsListForClient(
              ArtifactsListResponseSchema.parse(result.data),
              request,
            ),
          )
        default:
          return assertNever(result)
      }
    }
    if (authority !== null) {
      const result = await listAgentReadableArtifacts(db, user, authority, {
        baseUrl: url.origin,
        projectId,
        query,
        cursor,
      })
      switch (result.kind) {
        case 'invalid-cursor':
          return errorResponse(
            'validation_failed',
            'The cursor is invalid or does not match the requested filters.',
            400,
          )
        case 'missing-viewer':
          return new Response('Unauthorized', { status: 401 })
        case 'invalid-project':
          return errorResponse('invalid-destination', 'Invalid project.', 400)
        case 'ok':
          recordBotRead(db, context, 'artifact.list', auditSubject)
          return Response.json(
            artifactsListForClient(
              ArtifactsListResponseSchema.parse(result.data),
              request,
            ),
          )
        default:
          return assertNever(result)
      }
    }
    const result = await listCliArtifacts(db, user, {
      includeVersionSummaries: true,
      baseUrl: url.origin,
      projectId,
      query,
      cursor,
    })
    switch (result.kind) {
      case 'ok':
        recordBotRead(db, context, 'artifact.list', auditSubject)
        return Response.json(
          artifactsListForClient(
            ArtifactsListResponseSchema.parse(result.data),
            request,
          ),
        )
      case 'invalid-project':
        return errorResponse(
          'invalid-destination',
          'The project ID does not exist or is not available in this workspace.',
          400,
        )
      case 'invalid-cursor':
        return errorResponse(
          'validation_failed',
          'The cursor is invalid or does not match the requested filters.',
          400,
        )
      default: {
        return assertNever(result)
      }
    }
  })
}
