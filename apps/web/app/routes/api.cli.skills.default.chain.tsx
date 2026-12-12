import {
  SkillDefaultChainQuerySchema,
  SkillDefaultChainResponseSchema,
} from '@artifactshare/contract'
import { errorResponse, refusalResponse } from '~/lib/api-errors'
import { cliAgentAuthority } from '~/lib/cli-authority-policy'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { skillDefaultChain } from '~/services/skill/skill-default-chain.server'
import { skillsDisabledResponse } from '~/services/skill/skill-responses.server'
import type { Route } from './+types/api.cli.skills.default.chain'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function loader({ context, url }: Route.LoaderArgs) {
  const user = requireUser(context)
  const disabled = await skillsDisabledResponse(user.workspaceId)
  if (disabled) return disabled
  const query = SkillDefaultChainQuerySchema.safeParse({
    project_id: url.searchParams.get('project_id') ?? undefined,
  })
  if (!query.success)
    return errorResponse('invalid-query', 'Invalid project_id.', 400)
  const projectId = query.data.project_id ?? null
  const db = createDb()
  const [chain, project] = await Promise.all([
    skillDefaultChain(
      db,
      { user, agent: cliAgentAuthority(getCliAuthority(context)) },
      projectId,
    ),
    projectId === null
      ? null
      : db
          .selectFrom('artifact_containers')
          .select(['id', 'name'])
          .where('id', '=', projectId)
          .executeTakeFirst(),
  ])
  if (chain === null || (projectId !== null && !project))
    return refusalResponse('project-not-found')
  return Response.json(
    SkillDefaultChainResponseSchema.parse({
      destination: project ?? null,
      ...chain,
    }),
  )
}
