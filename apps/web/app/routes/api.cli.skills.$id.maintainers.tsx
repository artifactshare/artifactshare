import {
  ArtifactIdSchema,
  SkillMaintainerChangeRequestSchema,
  SkillMaintainerChangeResponseSchema,
  SkillMaintainersResponseSchema,
  type SkillMaintainersResponse,
} from '@artifactshare/contract'
import { errorResponse, methodNotAllowed } from '~/lib/api-errors'
import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { withDb } from '~/services/db.server'
import {
  changeSkillMaintainers,
  listSkillMaintainers,
  type SkillMaintainers,
} from '~/services/skill/skill-maintainers.server'
import {
  skillReadErrorResponse,
  skillsDisabledResponse,
} from '~/services/skill/skill-responses.server'
import { displayName } from '~/lib/team-management'
import type { Route } from './+types/api.cli.skills.$id.maintainers'

export const middleware = [requireUserApiWithBearerMiddleware]

function body(
  skill: { id: string; name: string },
  list: SkillMaintainers,
): SkillMaintainersResponse {
  return {
    skill,
    owner: list.owner,
    maintainers: list.maintainers.map(({ addedAt, ...person }) => ({
      ...person,
      added_at: addedAt,
    })),
    can_manage: list.canManage,
  }
}

async function guard(context: Route.LoaderArgs['context']) {
  const user = requireUser(context)
  const disabled = await skillsDisabledResponse(user.workspaceId)
  if (disabled) return { refused: disabled }
  const authority = getCliAuthority(context)
  if (authority !== null && authority.kind !== 'unrestricted')
    return { refused: cliScopeDeniedResponse() }
  return { user }
}

export async function loader({ context, params }: Route.LoaderArgs) {
  const checked = await guard(context)
  if (!checked.user) return checked.refused
  const id = ArtifactIdSchema.safeParse(params.id)
  if (!id.success) return skillReadErrorResponse({ kind: 'not-found' })
  const found = await withDb((db) =>
    listSkillMaintainers(db, checked.user, id.data),
  )
  if (!found) return skillReadErrorResponse({ kind: 'not-found' })
  return Response.json(
    SkillMaintainersResponseSchema.parse(body(found.skill, found.maintainers)),
  )
}

export async function action({ request, context, params }: Route.ActionArgs) {
  if (request.method !== 'POST') return methodNotAllowed()
  const checked = await guard(context)
  if (!checked.user) return checked.refused
  const id = ArtifactIdSchema.safeParse(params.id)
  if (!id.success) return skillReadErrorResponse({ kind: 'not-found' })
  const change = SkillMaintainerChangeRequestSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!change.success)
    return errorResponse(
      'invalid-request',
      'Send { add: "<email or user ID>" } or { remove: "<email or user ID>" }.',
      400,
    )
  const result = await withDb((db) =>
    changeSkillMaintainers(db, checked.user, id.data, change.data),
  )
  switch (result.kind) {
    case 'ok':
      return Response.json(
        SkillMaintainerChangeResponseSchema.parse({
          ...body(result.skill, result.maintainers),
          changed: result.changed,
          person: result.person,
        }),
      )
    case 'not-found':
      return skillReadErrorResponse({ kind: 'not-found' })
    case 'forbidden':
      return errorResponse(
        'forbidden',
        `Only the skill's owner and workspace admins can change its maintainers. Ask ${result.ownerName}, its owner.`,
        403,
        { details: { owner_name: result.ownerName } },
      )
    case 'unknown-person':
      return errorResponse(
        'skill_maintainer_not_found',
        'No active member or bot of the skill’s workspace has that email or user ID.',
        404,
      )
    case 'cannot-open':
      return errorResponse(
        'skill_maintainer_cannot_open',
        `${displayName(result.person)} cannot open this skill. Share the skill with them first, then add them.`,
        409,
        { details: { person: result.person } },
      )
  }
}
