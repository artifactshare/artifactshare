import {
  ArtifactIdSchema,
  SkillShowResponseSchema,
} from '@artifactshare/contract'
import { cliAgentAuthority } from '~/lib/cli-authority-policy'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { skillCatalogDetail } from '~/services/skill/skill-catalog.server'
import { skillShowBody } from '~/services/skill/skill-catalog-responses.server'
import {
  skillReadErrorResponse,
  skillsDisabledResponse,
} from '~/services/skill/skill-responses.server'
import type { Route } from './+types/api.cli.skills.$id.details'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function loader({ context, params, url }: Route.LoaderArgs) {
  const user = requireUser(context)
  const disabled = await skillsDisabledResponse(user.workspaceId)
  if (disabled) return disabled
  const id = ArtifactIdSchema.safeParse(params.id)
  if (!id.success) return skillReadErrorResponse({ kind: 'not-found' })
  const detail = await skillCatalogDetail(
    createDb(),
    { user, agent: cliAgentAuthority(getCliAuthority(context)) },
    id.data,
  )
  if (!detail) return skillReadErrorResponse({ kind: 'not-found' })
  return Response.json(
    SkillShowResponseSchema.parse(skillShowBody(detail, url.origin)),
  )
}
