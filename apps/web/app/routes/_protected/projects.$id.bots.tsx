import { data } from 'react-router'
import { z } from 'zod'
import type { Route } from './+types/projects.$id.bots'
import { assertNever } from '~/lib/assert-never'
import { isFlagOn } from '~/lib/feature-flags.server'
import { requireUser } from '~/middleware/context'
import {
  createWorkspaceBot,
  reissueWorkspaceBotCredential,
  removeBotProjectRole,
  stopWorkspaceBot,
  transferBotOwnership,
} from '~/modules/membership'
import { createDb } from '~/services/db.server'

const ProjectBotRequestSchema = z.discriminatedUnion('intent', [
  z.object({
    intent: z.literal('create'),
    name: z.string(),
    role: z.string(),
  }),
  z.object({
    intent: z.enum(['stop', 'reissue', 'remove-project']),
    botUserId: z.string().min(1),
  }),
  z.object({
    intent: z.literal('transfer-owner'),
    botUserId: z.string().min(1),
    ownerUserId: z.string().min(1),
  }),
])

export async function action({ request, params, context }: Route.ActionArgs) {
  const user = requireUser(context)
  const body: unknown = await request.json().catch(() => null)
  const intent =
    body && typeof body === 'object' && 'intent' in body
      ? String(body.intent)
      : ''
  const result = await submit(user, params.id, body)
  if (result.kind === 'ok') {
    const { kind, ...payload } = result
    return data(
      { ok: true as const, code: kind, intent, ...payload },
      { status: 200 },
    )
  }
  const code = result.kind
  const status =
    code === 'forbidden' || code === 'feature-not-available'
      ? 403
      : code === 'not-found'
        ? 404
        : ['bot-conflict', 'bot-stopped', 'bot-limit-reached'].includes(code)
          ? 409
          : 400
  return data({ ok: false as const, code, intent }, { status })
}

async function submit(
  user: { id: string; workspaceId: string },
  projectId: string,
  body: unknown,
) {
  const parsed = ProjectBotRequestSchema.safeParse(body)
  if (!parsed.success) return { kind: 'invalid-body' } as const
  const request = parsed.data
  const db = createDb()
  const actor = { id: user.id, workspaceId: user.workspaceId }
  switch (request.intent) {
    case 'create':
      if (!(await isFlagOn('bot-members', { workspaceId: user.workspaceId })))
        return { kind: 'feature-not-available' } as const
      return createWorkspaceBot(db, actor, {
        name: request.name,
        projectId,
        role: request.role,
      })
    case 'stop':
      return stopWorkspaceBot(db, actor, request.botUserId)
    case 'reissue':
      return reissueWorkspaceBotCredential(db, actor, request.botUserId)
    case 'remove-project':
      return removeBotProjectRole(db, actor, {
        botUserId: request.botUserId,
        projectId,
      })
    case 'transfer-owner':
      return transferBotOwnership(db, actor, {
        botUserId: request.botUserId,
        ownerUserId: request.ownerUserId,
      })
    default:
      return assertNever(request)
  }
}

export default function ProjectBotsRoute() {
  return null
}
