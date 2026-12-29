import type { ApiErrorCode } from '@artifactshare/contract'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import {
  decodeProjectCandidateCursor,
  isOwnedPendingAgentCode,
  isWorkspaceAdmin,
  listProjectCandidates,
  normalizeProjectCandidateQuery,
  type ProjectCandidatePurpose,
} from '~/modules/organize'
import type { Route } from './+types/api.project-candidates'

export const middleware = [requireUserApiMiddleware]

export async function loader({ request, context }: Route.LoaderArgs) {
  const user = requireUser(context)
  const params = new URL(request.url).searchParams
  const purpose = params.get('purpose')
  if (
    purpose !== 'bot-destination' &&
    purpose !== 'agent-approval' &&
    purpose !== 'app-destination'
  ) {
    return candidateError('unknown-purpose', 400)
  }
  let agentUserCode: string | undefined
  if (purpose === 'bot-destination') {
    if (!(await isWorkspaceAdmin(user))) {
      return candidateError('forbidden', 403)
    }
  } else if (purpose === 'agent-approval') {
    agentUserCode = (params.get('user_code') ?? '')
      .replace(/[^A-Za-z0-9]/g, '')
      .toUpperCase()
    if (agentUserCode.length !== 8) {
      return candidateError('invalid-user-code', 400)
    }
    if (!(await isOwnedPendingAgentCode(user, agentUserCode))) {
      return candidateError('not-found', 404)
    }
  }
  const query = normalizeProjectCandidateQuery(params.get('q'))
  const cursor = decodeProjectCandidateCursor(
    params.get('cursor'),
    purpose as ProjectCandidatePurpose,
    query,
  )
  if (cursor === 'invalid') {
    return candidateError('invalid-cursor', 400)
  }
  return Response.json(
    await listProjectCandidates({
      user,
      purpose,
      query,
      cursor,
      ...(agentUserCode ? { userCode: agentUserCode } : {}),
    }),
    { headers: { 'Cache-Control': 'private, no-store' } },
  )
}

function candidateError(code: ApiErrorCode, status: number): Response {
  return Response.json({ error: { code } }, { status })
}
