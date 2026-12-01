import type { ApiErrorCode } from '@artifactshare/contract'
import { env } from 'cloudflare:workers'
import type { Kysely } from 'kysely'
import { z } from 'zod'
import {
  errorResponse,
  refusalResponse,
  methodNotAllowed,
} from '~/lib/api-errors'
import { readJsonBody } from '~/lib/json-body.server'
import { getLocale } from '~/lib/i18n.server'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { buildUpgradeRequest } from '~/services/upgrade-request.server'
import type { DB } from '~/types/db'
import {
  archiveProjectContainer,
  deleteProjectContainer,
  unarchiveProjectContainer,
  type ProjectArchiveResult,
  type ProjectUnarchiveResult,
} from '~/services/project/project-lifecycle.server'
import type { Route } from './+types/api.projects.$id'

export const middleware = [requireUserApiMiddleware]

const ProjectActionSchema = z.object({
  action: z.enum(['archive', 'unarchive', 'delete']),
})

export async function action({ request, params, context }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    return methodNotAllowed()
  }
  const user = requireUser(context)
  const body = await readJsonBody(request, ProjectActionSchema)
  if (!body) return errorResponse('invalid-action', 'Invalid action.', 400)
  const op = body.action
  const db = createDb()

  if (op === 'archive') {
    return mapArchiveResult(
      await archiveProjectContainer(db, user.workspaceId, params.id, user.id),
    )
  }
  if (op === 'unarchive') {
    return await mapUnarchiveResult(
      db,
      user,
      getLocale(request, user.locale),
      await unarchiveProjectContainer(db, user.workspaceId, params.id, user.id),
    )
  }
  if (op === 'delete') {
    const result = await deleteProjectContainer(
      db,
      user.workspaceId,
      params.id,
      user.id,
    )
    if (result === 'not-found') {
      return refusalResponse('project-not-found')
    }
    if (result === 'forbidden') {
      return errorResponse('forbidden', 'Not allowed.', 403)
    }
    if (result === 'not-empty') {
      return errorResponse('not-empty', 'Project still has files.', 409)
    }
    if (typeof result === 'object') {
      const holder = result.holderName ?? 'another member'
      return Response.json(
        {
          error: {
            code: 'project-has-agent-credentials' satisfies ApiErrorCode,
            message: `Agent CLI credentials held by ${holder} still target this project.`,
            hint: 'Stop or revoke those credentials, then delete the project again.',
            recovery: { kind: 'ask_human' },
            details: { holder_name: result.holderName },
          },
        },
        { status: 409 },
      )
    }
    return Response.json({ ok: true })
  }
  return op satisfies never
}

function mapArchiveResult(result: ProjectArchiveResult): Response {
  if (result === 'not-found') {
    return refusalResponse('project-not-found')
  }
  if (result === 'forbidden') {
    return errorResponse('forbidden', 'Not allowed.', 403)
  }
  return Response.json({ ok: true })
}

async function mapUnarchiveResult(
  db: Kysely<DB>,
  user: {
    id: string
    workspaceId: string
    kind: 'human' | 'bot'
  },
  locale: 'en' | 'ja',
  result: ProjectUnarchiveResult,
): Promise<Response> {
  if (typeof result === 'object' && result.kind === 'project-name-conflict') {
    return errorResponse(
      'project-name-conflict',
      'An active project with this name already exists.',
      409,
    )
  }
  if (typeof result === 'object') {
    const upgradeRequest =
      result.billingWorkspaceId && result.observedPlan
        ? await buildUpgradeRequest({
            db,
            actor: user,
            billingWorkspaceId: result.billingWorkspaceId,
            limitType: 'projects',
            observedPlan: result.observedPlan,
            locale,
            appBaseUrl: env.BETTER_AUTH_URL,
          })
        : null
    return errorResponse(
      'project-limit-reached',
      `You've reached your plan's project limit (${result.limit} projects). Upgrade your plan or archive existing projects. See /settings/billing for upgrade options.`,
      403,
      upgradeRequest
        ? {
            details: { upgrade_request: upgradeRequest },
            headers: { 'Cache-Control': 'private, no-store' },
          }
        : undefined,
    )
  }
  return mapArchiveResult(result)
}
