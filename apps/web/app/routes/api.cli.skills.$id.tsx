import {
  ArtifactIdSchema,
  SkillGetQuerySchema,
  SkillGetResponseSchema,
  SkillSourceChangeRequestSchema,
  SkillSourceChangeResponseSchema,
} from '@artifactshare/contract'
import { errorResponse, methodNotAllowed } from '~/lib/api-errors'
import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import { cliAgentAuthority } from '~/lib/cli-authority-policy'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { withDb } from '~/services/db.server'
import { getSkill } from '~/services/skill/skill-read.server'
import { SkillOrOfficialIdSchema } from '~/services/skill/skill-official.server'
import {
  setSourceFollows,
  sourceProblemText,
  updateSkillToNewerCommit,
  type UpdateToNewerCommitResult,
} from '~/services/skill/skill-source.server'
import {
  skillGetBody,
  skillReadErrorResponse,
  skillsDisabledResponse,
  skillWriteForbiddenResponse,
} from '~/services/skill/skill-responses.server'
import type { Route } from './+types/api.cli.skills.$id'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function loader({ context, params, url }: Route.LoaderArgs) {
  const user = requireUser(context)
  const disabled = await skillsDisabledResponse(user.workspaceId)
  if (disabled) return disabled
  const id = SkillOrOfficialIdSchema.safeParse(params.id)
  const query = SkillGetQuerySchema.safeParse({
    version: url.searchParams.get('version') ?? undefined,
    choice: url.searchParams.get('choice') ?? undefined,
  })
  if (!id.success) return skillReadErrorResponse({ kind: 'not-found' })
  if (!query.success)
    return errorResponse(
      'invalid-query',
      'version must be a positive version number, and choice default or chosen.',
      400,
    )

  const result = await withDb((db) =>
    getSkill(
      db,
      {
        user,
        surface: 'cli',
        agent: cliAgentAuthority(getCliAuthority(context)),
      },
      id.data,
      query.data.version ?? null,
      // compat: CLI 0.27.0 and older send no choice; their reads were checked as default reads.
      query.data.choice ?? 'default',
    ),
  )
  if (result.kind !== 'ok') return skillReadErrorResponse(result)
  return Response.json(
    SkillGetResponseSchema.parse(skillGetBody(result.skill, url.origin)),
  )
}

export async function action({ request, context, params }: Route.ActionArgs) {
  if (request.method !== 'POST') return methodNotAllowed()
  const user = requireUser(context)
  const disabled = await skillsDisabledResponse(user.workspaceId)
  if (disabled) return disabled
  const authority = getCliAuthority(context)
  if (authority !== null && authority.kind !== 'unrestricted')
    return cliScopeDeniedResponse()
  const id = ArtifactIdSchema.safeParse(params.id)
  if (!id.success) return skillReadErrorResponse({ kind: 'not-found' })
  const body = SkillSourceChangeRequestSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!body.success)
    return errorResponse(
      'invalid-request',
      'Send { follows: true | false } or { update: "newer-commit" }.',
      400,
    )
  const change = body.data
  if ('follows' in change) {
    const result = await withDb((db) =>
      setSourceFollows(db, user, id.data, change.follows),
    )
    if (result === 'not-found')
      return skillReadErrorResponse({ kind: 'not-found' })
    if (result === 'no-source') return noSourceResponse()
    if (result !== 'ok') return skillWriteForbiddenResponse(result)
    return Response.json(
      SkillSourceChangeResponseSchema.parse({ follows: change.follows }),
    )
  }
  return updateResponse(
    await withDb((db) => updateSkillToNewerCommit(db, user, id.data)),
  )
}

function noSourceResponse(): Response {
  return errorResponse(
    'skill-has-no-source',
    'This skill was not published from a GitHub source.',
    409,
  )
}

function updateResponse(result: UpdateToNewerCommitResult): Response {
  if (result.kind === 'ok')
    return Response.json(
      SkillSourceChangeResponseSchema.parse({
        version_number: result.versionNumber,
        commit: result.commit,
      }),
    )
  if (result.kind === 'no-source') return noSourceResponse()
  if (result.kind === 'up-to-date')
    return Response.json(SkillSourceChangeResponseSchema.parse({}))
  if (result.kind === 'not-found' || result.kind === 'not-a-skill')
    return skillReadErrorResponse({ kind: 'not-found' })
  if (result.kind === 'skill-write-forbidden')
    return skillWriteForbiddenResponse(result)
  return errorResponse(
    'skill-source-unavailable',
    sourceProblemText(result),
    422,
  )
}
