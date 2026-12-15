import {
  SkillDefaultQuerySchema,
  SkillDefaultResponseSchema,
  SkillDefaultSetRequestSchema,
  SkillDefaultSetResponseSchema,
} from '@artifactshare/contract'
import type { z } from 'zod'
import {
  errorResponse,
  methodNotAllowed,
  refusalResponse,
} from '~/lib/api-errors'
import { assertNever } from '~/lib/assert-never'
import type { SessionUser } from '~/lib/user'
import { isFlagOn } from '~/lib/feature-flags.server'
import { cliAgentAuthority } from '~/lib/cli-authority-policy'
import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { ctxContext, getCliAuthority, requireUser } from '~/middleware/context'
import { withDb } from '~/services/db.server'
import {
  setDefaultSkill,
  type SetDefaultSkillResult,
} from '~/services/skill/skill-defaults.server'
import {
  chooseSkill,
  skillCandidates,
  type SkillReader,
  type SkillRequest,
} from '~/services/skill/skill-read.server'
import {
  officialSkillRefusalResponse,
  skillReadErrorResponse,
  skillsDisabledResponse,
} from '~/services/skill/skill-responses.server'
import {
  outlastRequest,
  resolveSkillId,
  SkillOrOfficialIdSchema,
} from '~/services/skill/skill-official.server'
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
    artifact_id: url.searchParams.get('artifact_id') ?? undefined,
    name: url.searchParams.get('name') ?? undefined,
    none: url.searchParams.get('none') ?? undefined,
    workspace_default: url.searchParams.get('workspace_default') ?? undefined,
  })
  if (!query.success)
    return errorResponse('invalid-query', 'Invalid skill query.', 400)
  const request = skillRequest(query.data)
  if (request === null)
    return errorResponse(
      'invalid-query',
      'Pass one of project_id, artifact_id, name, or none.',
      400,
    )

  const reader = {
    user,
    surface: 'cli' as const,
    agent: cliAgentAuthority(getCliAuthority(context)),
  }
  const chosen = await withDb((db) => chooseSkill(db, reader, request))
  switch (chosen.kind) {
    case 'project-not-found':
      return refusalResponse('project-not-found')
    case 'artifact-not-found':
      return skillReadErrorResponse({ kind: 'not-found' })
    case 'declined':
      return Response.json(
        SkillDefaultResponseSchema.parse({ source: null, skill: null }),
      )
    case 'ok':
      // compat: CLI 0.26.1 and older reject a workspace source, so they get none.
      if (chosen.source !== 'workspace' || query.data.workspace_default)
        return Response.json(
          SkillDefaultResponseSchema.parse({
            source: chosen.source,
            skill: { id: chosen.skill.id, name: chosen.skill.name },
          }),
        )
      return await candidatesResponse(reader)
    case 'no-skill':
      return Response.json(
        SkillDefaultResponseSchema.parse({
          source: null,
          skill: null,
          candidates: chosen.candidates,
          more_candidates: chosen.more,
          ...(chosen.nameMatch ? { name_match: chosen.nameMatch } : {}),
        }),
      )
    default:
      return assertNever(chosen)
  }
}

async function candidatesResponse(reader: SkillReader): Promise<Response> {
  const { candidates, more } = await withDb((db) => skillCandidates(db, reader))
  return Response.json(
    SkillDefaultResponseSchema.parse({
      source: null,
      skill: null,
      candidates,
      more_candidates: more,
    }),
  )
}

function skillRequest(
  query: z.infer<typeof SkillDefaultQuerySchema>,
): SkillRequest | null {
  const given = [
    query.project_id,
    query.artifact_id,
    query.name,
    query.none,
  ].filter((value) => value !== undefined)
  if (given.length > 1) return null
  if (query.none) return { kind: 'none' }
  if (query.name !== undefined) return { kind: 'name', name: query.name }
  if (query.artifact_id !== undefined)
    return { kind: 'artifact', artifactId: query.artifact_id }
  return { kind: 'default', projectId: query.project_id ?? null }
}

export async function action({ request, context }: Route.ActionArgs) {
  if (request.method !== 'PUT') return methodNotAllowed()
  const user = requireUser(context)
  const disabled = await skillsDisabledResponse(user.workspaceId)
  if (disabled) return disabled
  const authority = getCliAuthority(context)
  if (authority !== null && authority.kind !== 'unrestricted')
    return cliScopeDeniedResponse()
  const body = SkillDefaultSetRequestSchema.extend({
    skill_id: SkillOrOfficialIdSchema.nullable(),
  }).safeParse(await request.json().catch(() => null))
  if (!body.success)
    return errorResponse(
      'invalid-request',
      'Send { skill_id, project_id? }; skill_id null clears the default.',
      400,
    )

  if (body.data.workspace && body.data.project_id !== undefined)
    return errorResponse(
      'invalid-request',
      'Send project_id or workspace, not both.',
      400,
    )
  const waitUntil = (promise: Promise<unknown>) =>
    context.get(ctxContext).waitUntil(promise)
  return await outlastRequest(
    chooseDefault(user, body.data, waitUntil),
    waitUntil,
  )
}

async function chooseDefault(
  user: SessionUser,
  request: {
    skill_id: string | null
    project_id?: string | undefined
    workspace?: boolean | undefined
  },
  waitUntil: (promise: Promise<unknown>) => void,
): Promise<Response> {
  const chosen = request.skill_id
  const resolved =
    chosen === null
      ? null
      : await withDb((db) => resolveSkillId(db, user, chosen, waitUntil))
  if (resolved && resolved.kind !== 'ok')
    return officialSkillRefusalResponse(resolved)
  const skillId = resolved?.id ?? null
  if (request.workspace) {
    const updated = await withDb((db) =>
      updateWorkspaceSkillSettings(db, user, { defaultSkillId: skillId }),
    )
    return workspaceDefaultResponse(updated)
  }
  const projectId = request.project_id ?? null
  const result = await withDb((db) =>
    setDefaultSkill(db, user, { projectId, skillId }),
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
