import {
  ArtifactIdSchema,
  SkillGetQuerySchema,
  SkillGetResponseSchema,
} from '@artifactshare/contract'
import { errorResponse } from '~/lib/api-errors'
import { cliAgentAuthority } from '~/lib/cli-authority-policy'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { withDb } from '~/services/db.server'
import { getSkill } from '~/services/skill/skill-read.server'
import {
  skillGetBody,
  skillReadErrorResponse,
  skillsDisabledResponse,
} from '~/services/skill/skill-responses.server'
import type { Route } from './+types/api.cli.skills.$id'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function loader({ context, params, url }: Route.LoaderArgs) {
  const user = requireUser(context)
  const disabled = await skillsDisabledResponse(user.workspaceId)
  if (disabled) return disabled
  const id = ArtifactIdSchema.safeParse(params.id)
  const query = SkillGetQuerySchema.safeParse({
    version: url.searchParams.get('version') ?? undefined,
  })
  if (!id.success) return skillReadErrorResponse({ kind: 'not-found' })
  if (!query.success)
    return errorResponse(
      'invalid-query',
      'version must be a positive version number.',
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
    ),
  )
  if (result.kind !== 'ok') return skillReadErrorResponse(result)
  return Response.json(
    SkillGetResponseSchema.parse(skillGetBody(result.skill, url.origin)),
  )
}
