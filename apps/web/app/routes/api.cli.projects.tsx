import { cliAgentAuthority } from '~/lib/cli-authority-policy'
import {
  ProjectCreateRequestSchema,
  ProjectCreateResponseSchema,
  ProjectsListResponseSchema,
} from '@artifactshare/contract'
import { env } from 'cloudflare:workers'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import {
  errorResponse,
  selfUploadDisabledResponse,
  methodNotAllowed,
} from '~/lib/api-errors'
import { withDb } from '~/services/db.server'
import {
  normalizeProjectDescription,
  normalizeProjectName,
  parseProjectBaseVisibility,
  createProjectContainer,
  listPlacementProjects,
} from '~/modules/organize'
import { checkUploadAccess } from '~/services/upload/upload-access.server'
import { buildUpgradeRequest } from '~/services/upgrade-request.server'
import type { Route } from './+types/api.cli.projects'
import {
  isAgentPublishableDestination,
  type ShareableScope,
} from '~/modules/access'
import { isFlagOn } from '~/lib/feature-flags.server'
import { projectDefaultSkills } from '~/services/skill/skill-defaults.server'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function loader({ context }: Route.LoaderArgs) {
  const user = requireUser(context)
  const authority = cliAgentAuthority(getCliAuthority(context))
  const scope: ShareableScope =
    authority !== null
      ? { kind: 'agent', viewerUserId: user.id, authority }
      : {
          kind: 'workspace',
          viewerUserId: user.id,
          workspaceId: user.workspaceId,
        }
  const skills = (await isFlagOn('skills', { workspaceId: user.workspaceId }))
    ? await withDb((db) => projectDefaultSkills(db, scope))
    : null
  if (authority !== null) {
    const candidates = authority.ordinaryBot
      ? [...(authority.approvedProjects ?? [])].sort((a, b) =>
          a.id === authority.projectId
            ? -1
            : b.id === authority.projectId
              ? 1
              : a.id.localeCompare(b.id),
        )
      : [{ id: authority.projectId, name: authority.projectNameSnapshot }]
    const projects = await withDb(async (db) => {
      const rows = await Promise.all(
        candidates.map(async (project) =>
          (await isAgentPublishableDestination(db, user, authority, project.id))
            ? {
                id: project.id,
                name: project.name,
                description: null,
                base_visibility: 'restricted',
                file_count: null,
                updated_at: null,
                ...(skills && {
                  default_skill: skills.get(project.id) ?? null,
                }),
              }
            : null,
        ),
      )
      return rows.filter((row) => row !== null)
    })
    return Response.json(ProjectsListResponseSchema.parse({ projects }))
  }

  const projects = await withDb(
    async (db) => await listPlacementProjects(db, user.workspaceId, user),
  )
  return Response.json(
    ProjectsListResponseSchema.parse({
      projects: projects.map((project) => ({
        id: project.id,
        name: project.name,
        description: project.description,
        base_visibility: project.baseVisibility,
        file_count: project.fileCount,
        updated_at: project.updatedAt,
        ...(skills && { default_skill: skills.get(project.id) ?? null }),
      })),
    }),
  )
}

export async function action({ request, context }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    return methodNotAllowed()
  }
  const user = requireUser(context)
  const body = await request.json().catch(() => null)
  const parsedBody = ProjectCreateRequestSchema.safeParse(
    body && typeof body === 'object' && !Array.isArray(body)
      ? {
          ...body,
          description: normalizeProjectDescription(
            'description' in body ? body.description : undefined,
          ),
        }
      : body,
  )
  if (!parsedBody.success) return projectCreateValidationError(parsedBody.error)

  const name = normalizeProjectName(parsedBody.data.name)
  if (!name) {
    return errorResponse('validation-failed', 'Project name is required.', 400)
  }
  const description = normalizeProjectDescription(parsedBody.data.description)
  const baseVisibility = parseProjectBaseVisibility(
    parsedBody.data.base_visibility,
  )

  const permission = await checkUploadAccess(user)
  if (permission.kind !== 'allowed') {
    return selfUploadDisabledResponse()
  }

  const result = await withDb(async (db) => {
    const created = await createProjectContainer(
      db,
      user.workspaceId,
      user.id,
      {
        name,
        description,
        baseVisibility,
      },
    )
    if (created.kind === 'project-limit-reached') {
      return {
        kind: 'project-limit-reached' as const,
        limit: created.limit,
        upgradeRequest:
          created.billingWorkspaceId && created.observedPlan
            ? await buildUpgradeRequest({
                db,
                actor: {
                  id: user.id,
                  workspaceId: user.workspaceId,
                  kind: user.kind,
                },
                billingWorkspaceId: created.billingWorkspaceId,
                limitType: 'projects',
                observedPlan: created.observedPlan,
                locale:
                  user.kind === 'bot' || user.locale !== 'ja' ? 'en' : 'ja',
                appBaseUrl: env.BETTER_AUTH_URL,
              })
            : null,
      }
    }
    if (created.kind === 'project-name-conflict') {
      return { kind: 'project-name-conflict' as const }
    }
    return { kind: 'created' as const, id: created.id }
  })
  if (result.kind === 'project-name-conflict') {
    return errorResponse(
      'project-name-conflict',
      'An active project with this name already exists.',
      409,
    )
  }
  if (result.kind === 'project-limit-reached') {
    return errorResponse(
      'project-limit-reached',
      `You've reached your plan's project limit (${result.limit} projects). Upgrade your plan or archive existing projects. See /settings/billing for upgrade options.`,
      403,
      result.upgradeRequest
        ? {
            details: { upgrade_request: result.upgradeRequest },
            headers: { 'Cache-Control': 'private, no-store' },
          }
        : undefined,
    )
  }

  return Response.json(
    ProjectCreateResponseSchema.parse({
      project: {
        id: result.id,
        name,
        description,
        base_visibility: baseVisibility,
      },
    }),
  )
}

function projectCreateValidationError(error: {
  issues: readonly { path: readonly PropertyKey[] }[]
}): Response {
  const paths = new Set(error.issues.map((issue) => issue.path[0]))
  if (paths.has('name')) {
    return errorResponse('validation-failed', 'Project name is required.', 400)
  }
  if (paths.has('base_visibility')) {
    return errorResponse(
      'validation-failed',
      'Project visibility must be workspace or private.',
      400,
    )
  }
  if (paths.has('description')) {
    return errorResponse(
      'validation-failed',
      'Project description is invalid.',
      400,
    )
  }
  return errorResponse('validation-failed', 'Project name is required.', 400)
}
