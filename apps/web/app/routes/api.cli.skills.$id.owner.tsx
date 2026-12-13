import {
  ArtifactIdSchema,
  SkillTransferRequestSchema,
  SkillTransferResponseSchema,
} from '@artifactshare/contract'
import { errorResponse, methodNotAllowed } from '~/lib/api-errors'
import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import { displayName } from '~/lib/team-management'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { withDb } from '~/services/db.server'
import { skillMaintainersBody } from '~/services/skill/skill-maintainers.server'
import { transferSkill } from '~/services/skill/skill-transfer.server'
import {
  skillReadErrorResponse,
  skillsDisabledResponse,
} from '~/services/skill/skill-responses.server'
import type { Route } from './+types/api.cli.skills.$id.owner'

export const middleware = [requireUserApiWithBearerMiddleware]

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
  const input = SkillTransferRequestSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!input.success)
    return errorResponse(
      'invalid-request',
      'Send { to: "<email or user ID>", keep_previous: true | false }.',
      400,
    )
  const result = await withDb((db) =>
    transferSkill(db, user, id.data, {
      to: input.data.to,
      keepPrevious: input.data.keep_previous ?? true,
    }),
  )
  switch (result.kind) {
    case 'ok':
      return Response.json(
        SkillTransferResponseSchema.parse({
          ...skillMaintainersBody(result.skill, result.maintainers),
          changed: result.changed,
          previous_owner: result.previousOwner,
          kept_previous: result.keptPrevious,
        }),
      )
    case 'not-found':
      return skillReadErrorResponse({ kind: 'not-found' })
    case 'forbidden':
      return errorResponse(
        'forbidden',
        `Only the skill's owner and workspace admins can transfer it. Ask ${result.ownerName}, its owner.`,
        403,
        { details: { owner_name: result.ownerName } },
      )
    case 'unknown-person':
      return errorResponse(
        'skill_recipient_not_found',
        'No active member or running bot of the skill’s workspace has that email or user ID.',
        404,
      )
    case 'cannot-open':
      return errorResponse(
        'skill_recipient_cannot_open',
        `${displayName(result.person)} cannot open this skill. Share the skill with them first, then transfer it.`,
        409,
        { details: { person: result.person } },
      )
    case 'bot-needs-project':
      return errorResponse(
        'skill_recipient_needs_project',
        `${displayName(result.person)} is a bot, and bots own skills only in projects. Move the skill into a project first, then transfer it.`,
        409,
        { details: { person: result.person } },
      )
  }
}
