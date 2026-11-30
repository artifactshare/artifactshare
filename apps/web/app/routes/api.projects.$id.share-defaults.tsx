import { z } from 'zod'
import { errorResponse } from '~/lib/api-errors'
import { readJson } from '~/lib/json-body.server'
import { MAX_EMAILS_PER_REQUEST, MAX_GRANT_EMAILS } from '~/lib/grant-emails'
import { isExternalPostingEnabledForWorkspace } from '~/services/project-external-posting.server'
import { PROJECT_SHARE_ROLES } from '~/lib/shareable-types'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import {
  canEditProjectContainer,
  getProjectContainerWorkspaceId,
} from '~/services/projects.server'
import {
  lookupProjectShareDefaultUsers,
  saveProjectShareDefaults,
  type ProjectShareDefault,
} from '~/services/project-share-defaults.server'
import type { Route } from './+types/api.projects.$id.share-defaults'

export const middleware = [requireUserApiMiddleware]

export type ShareDefaultsLookupResponse = {
  entries: { email: string; user: ProjectShareDefault['user'] }[]
}

const IntentSchema = z.object({ action: z.literal('lookup') })

const LookupSchema = IntentSchema.extend({
  emails: z.array(z.string()).max(MAX_EMAILS_PER_REQUEST),
})

const roleEntries = z
  .array(z.object({ email: z.string(), role: z.enum(PROJECT_SHARE_ROLES) }))
  .default([])

const SaveSchema = z.object({
  addEmails: z.array(z.string()).default([]),
  addEntries: roleEntries,
  removeEmails: z.array(z.string()).default([]),
  roleChanges: roleEntries,
})

function parseShareDefaultsBody(raw: unknown) {
  if (IntentSchema.safeParse(raw).success) {
    const lookup = LookupSchema.safeParse(raw)
    return lookup.success
      ? { kind: 'lookup' as const, emails: lookup.data.emails }
      : { kind: 'invalid-lookup' as const }
  }
  const save = SaveSchema.safeParse(raw)
  return save.success
    ? { kind: 'save' as const, changes: save.data }
    : { kind: 'invalid-save' as const }
}

export function loader() {
  return new Response('Method Not Allowed', { status: 405 })
}

export async function action({ request, params, context }: Route.ActionArgs) {
  if (request.method !== 'POST') {
    return new Response('Method Not Allowed', { status: 405 })
  }

  const user = requireUser(context)

  const body = parseShareDefaultsBody(await readJson(request))
  if (body.kind === 'invalid-lookup') {
    return errorResponse('invalid-lookup-body', 'Invalid lookup body.', 400)
  }
  if (body.kind === 'invalid-save') {
    return errorResponse('invalid-save-body', 'Invalid save body.', 400)
  }
  const db = createDb()
  const projectWorkspaceId = await getProjectContainerWorkspaceId(db, params.id)
  if (!projectWorkspaceId) {
    return errorResponse('not-found', 'Project not found.', 404)
  }
  const managerRoleEnabled = await isExternalPostingEnabledForWorkspace(
    db,
    projectWorkspaceId,
  )

  if (body.kind === 'lookup') {
    const result = await lookupProjectShareDefaultUsers(
      db,
      projectWorkspaceId,
      params.id,
      user,
      body.emails,
      { managerRoleEnabled },
    )
    if (result.kind === 'not-found') {
      return errorResponse('not-found', 'Project not found.', 404)
    }
    return Response.json({
      entries: result.entries,
    } satisfies ShareDefaultsLookupResponse)
  }

  const { changes } = body
  const lists = [
    changes.addEmails,
    changes.addEntries,
    changes.removeEmails,
    changes.roleChanges,
  ]
  if (lists.some((list) => list.length > MAX_EMAILS_PER_REQUEST)) {
    return errorResponse('invalid-save-body', 'Too many emails.', 400)
  }
  if (lists.every((list) => list.length === 0)) {
    return errorResponse('invalid-save-body', 'No changes to save.', 400)
  }

  const canEdit = await canEditProjectContainer(
    db,
    projectWorkspaceId,
    params.id,
    user,
    { managerRoleEnabled },
  )
  if (!canEdit) return errorResponse('forbidden', 'Forbidden.', 403)

  const result = await saveProjectShareDefaults(
    db,
    projectWorkspaceId,
    params.id,
    user,
    changes,
    user.email,
    {
      allowNonViewerRoles: managerRoleEnabled,
      managerRoleEnabled,
    },
  )
  switch (result) {
    case 'ok':
      return Response.json({ ok: true })
    case 'not-found':
      return errorResponse('not-found', 'Project not found.', 404)
    case 'forbidden':
      return errorResponse('forbidden', 'Forbidden.', 403)
    case 'too-many':
      return errorResponse(
        'too-many-grants',
        `Add up to ${MAX_GRANT_EMAILS} email addresses.`,
        400,
      )
    case 'role-not-allowed':
      return errorResponse(
        'role-not-allowed',
        'Role grants are not enabled.',
        400,
      )
    case 'grant-target-invalid':
      return errorResponse(
        'grant-target-invalid',
        'A grant change did not apply; reload the audience and retry.',
        400,
      )
    case 'bot-stopped-grant-rejected':
      return errorResponse(
        'bot-stopped-grant-rejected',
        'This bot has been stopped and cannot receive grants.',
        400,
      )
    case 'bot-grant-role-invalid':
      return errorResponse(
        'bot-grant-role-invalid',
        'Bots can only be viewers or contributors.',
        400,
      )
    case 'bot-grant-workspace-invalid':
      return errorResponse(
        'bot-grant-workspace-invalid',
        "Bots can only join audiences in their own workspace's projects.",
        400,
      )
  }
}
