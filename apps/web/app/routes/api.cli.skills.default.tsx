import {
  SkillDefaultQuerySchema,
  SkillDefaultResponseSchema,
  SkillDefaultSetRequestSchema,
  SkillDefaultSetResponseSchema,
} from '@artifactshare/contract'
import {
  errorResponse,
  methodNotAllowed,
  refusalResponse,
} from '~/lib/api-errors'
import { assertNever } from '~/lib/assert-never'
import { isFlagOn } from '~/lib/feature-flags.server'
import { cliAgentAuthority } from '~/lib/cli-authority-policy'
import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { withDb } from '~/services/db.server'
import {
  setDefaultSkill,
  type SetDefaultSkillResult,
} from '~/services/skill/skill-defaults.server'
import {
  resolveDefaultSkill,
  skillCandidates,
} from '~/services/skill/skill-read.server'
import {
  skillReadErrorResponse,
  skillsDisabledResponse,
} from '~/services/skill/skill-responses.server'
import {
  updateWorkspaceSkillSettings,
  type UpdateWorkspaceSkillSettingsResult,
} from '~/services/skill/workspace-skill-settings.server'
import type { Route } from './+types/api.cli.skills.default'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function loader({ context, url }: Route.LoaderArgs) {
  const user = requireUser(context)
  if (!(await isFlagOn('skills', { workspaceId: user.workspaceId })))
    return Response.json(
      SkillDefaultResponseSchema.parse({ source: null, skill: null }),
    )
  const query = SkillDefaultQuerySchema.safeParse({
    project_id: url.searchParams.get('project_id') ?? undefined,
    workspace_default: url.searchParams.get('workspace_default') ?? undefined,
  })
  if (!query.success)
    return errorResponse('invalid-query', 'Invalid project_id.', 400)

  const reader = {
    user,
    surface: 'cli' as const,
    agent: cliAgentAuthority(getCliAuthority(context)),
  }
  const body = await withDb(async (db) => {
    const result = await resolveDefaultSkill(
      db,
      reader,
      query.data.project_id ?? null,
    )
    if (result.kind === 'project-not-found') return null
    // compat: CLI 0.26.1 and older reject a workspace source, so they get none.
    if (
      result.kind === 'ok' &&
      (result.source !== 'workspace' || query.data.workspace_default)
    )
      return { source: result.source, skill: result.skill }
    const candidates = await skillCandidates(db, reader)
    return {
      source: null,
      skill: null,
      candidates: candidates.skills,
      more_candidates: candidates.more,
    }
  })
  if (body === null) return refusalResponse('project-not-found')
  return Response.json(SkillDefaultResponseSchema.parse(body))
}

export async function action({ request, context }: Route.ActionArgs) {
  if (request.method !== 'PUT') return methodNotAllowed()
  const user = requireUser(context)
  const disabled = await skillsDisabledResponse(user.workspaceId)
  if (disabled) return disabled
  const authority = getCliAuthority(context)
  if (authority !== null && authority.kind !== 'unrestricted')
    return cliScopeDeniedResponse()
  const body = SkillDefaultSetRequestSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!body.success)
    return errorResponse(
      'invalid-request',
      'Send { skill_id, project_id? }; skill_id null clears the default.',
      400,
    )

  if (body.data.workspace) {
    if (body.data.project_id !== undefined)
      return errorResponse(
        'invalid-request',
        'Send project_id or workspace, not both.',
        400,
      )
    const skillId = body.data.skill_id
    const updated = await withDb((db) =>
      updateWorkspaceSkillSettings(db, user, { defaultSkillId: skillId }),
    )
    return workspaceDefaultResponse(updated)
  }
  const projectId = body.data.project_id ?? null
  const result = await withDb((db) =>
    setDefaultSkill(db, user, { projectId, skillId: body.data.skill_id }),
  )
  return setDefaultResponse(projectId, result)
}

function workspaceDefaultResponse(
  result: UpdateWorkspaceSkillSettingsResult,
): Response {
  switch (result.kind) {
    case 'ok': {
      const chosen = result.settings.defaultSkill
      return Response.json(
        SkillDefaultSetResponseSchema.parse({
          project_id: null,
          workspace: true,
          skill: chosen && { id: chosen.id, name: chosen.name },
        }),
      )
    }
    case 'forbidden':
      return errorResponse(
        'forbidden',
        "Only a workspace admin can set the workspace's default skill.",
        403,
      )
    case 'skill-not-found':
      return skillReadErrorResponse({ kind: 'not-found' })
    case 'skill-not-shared-with-workspace':
      return errorResponse(
        'skill-not-shared-with-workspace',
        "Everyone in the workspace must be able to open the workspace's default skill. Share the skill with the workspace first.",
        400,
      )
    default:
      return assertNever(result)
  }
}

function setDefaultResponse(
  projectId: string | null,
  result: SetDefaultSkillResult,
): Response {
  switch (result.kind) {
    case 'ok':
      return Response.json(
        SkillDefaultSetResponseSchema.parse({
          project_id: projectId,
          skill: result.skill,
        }),
      )
    case 'project-not-found':
      return refusalResponse('project-not-found')
    case 'project-archived':
      return errorResponse(
        'project-archived',
        'The project is archived; unarchive it to change its default skill.',
        409,
      )
    case 'forbidden':
      return errorResponse(
        'forbidden',
        "Only the project's managers or a workspace admin can set its default skill.",
        403,
      )
    case 'skill-not-found':
      return skillReadErrorResponse({ kind: 'not-found' })
    case 'skill-not-in-workspace':
      return errorResponse(
        'skill-not-in-workspace',
        'A default skill must be a skill of this workspace.',
        400,
      )
    case 'skill-not-shared-with-project':
      return errorResponse(
        'skill-not-shared-with-project',
        "The project's members cannot open this skill, so it cannot be the project's default. Publish it into the project with skill publish --project, or share it with the workspace.",
        400,
      )
    default:
      return assertNever(result)
  }
}
