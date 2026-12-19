import { data } from 'react-router'
import { z } from 'zod'
import type { Route } from './+types/projects.$id.bots'
import { assertNever } from '~/lib/assert-never'
import {
  botCreateInterrupted,
  projectBotCreateFormSchema,
} from '~/lib/bot-form'
import { isFlagOn } from '~/lib/feature-flags.server'
import { isFormSubmission } from '~/lib/form'
import {
  interruptible,
  runConfirmedMutation,
} from '~/lib/interrupted-submission'
import { confirmationResult } from '~/lib/settings-confirmation'
import { requireUser } from '~/middleware/context'
import {
  createWorkspaceBot,
  reissueWorkspaceBotCredential,
  stopWorkspaceBot,
  transferBotOwnership,
} from '~/modules/membership'
import { createDb } from '~/services/db.server'
import { submitBotCreate } from './+lib/bot-create.server'

const ProjectBotRequestSchema = z.discriminatedUnion('intent', [
  z.object({
    intent: z.enum(['stop', 'reissue']),
    botUserId: z.string().min(1),
  }),
  z.object({
    intent: z.literal('transfer-owner'),
    botUserId: z.string().min(1),
    ownerUserId: z.string().min(1),
  }),
])

export function action(args: Route.ActionArgs) {
  return runConfirmedMutation(() => respond(args))
}

export async function clientAction(args: Route.ClientActionArgs) {
  const { request, serverAction } = args
  if (isFormSubmission(request))
    return interruptible(args, botCreateInterrupted)
  const body: unknown = await request
    .clone()
    .json()
    .catch(() => null)
  return confirmationResult(bodyIntent(body), serverAction)
}

function bodyIntent(body: unknown) {
  return body && typeof body === 'object' && 'intent' in body
    ? String(body.intent)
    : ''
}

async function respond({ request, params, context }: Route.ActionArgs) {
  const user = requireUser(context)
  if (isFormSubmission(request))
    return createProjectBot(user, params.id, await request.formData())
  const body: unknown = await request.json().catch(() => null)
  const intent = bodyIntent(body)
  const result = await submit(user, body)
  if (result.kind === 'ok') {
    const { kind, ...payload } = result
    return data(
      { ok: true as const, code: kind, intent, ...payload },
      { status: 200 },
    )
  }
  const code = result.kind
  const status =
    code === 'forbidden'
      ? 403
      : code === 'not-found'
        ? 404
        : ['bot-conflict', 'bot-stopped'].includes(code)
          ? 409
          : 400
  return data({ ok: false as const, code, intent }, { status })
}

function createProjectBot(
  user: { id: string; workspaceId: string },
  projectId: string,
  form: FormData,
) {
  const actor = { id: user.id, workspaceId: user.workspaceId }
  return submitBotCreate(form, projectBotCreateFormSchema, async (bot) =>
    (await isFlagOn('bot-members', { workspaceId: user.workspaceId }))
      ? createWorkspaceBot(createDb(), actor, {
          ...bot,
          projectId,
          businessBotLimit: await isFlagOn('business-bot-limit', {
            workspaceId: user.workspaceId,
          }),
        })
      : { kind: 'feature-not-available' as const },
  )
}

function submit(user: { id: string; workspaceId: string }, body: unknown) {
  const parsed = ProjectBotRequestSchema.safeParse(body)
  if (!parsed.success) return { kind: 'invalid-body' } as const
  const request = parsed.data
  const db = createDb()
  const actor = { id: user.id, workspaceId: user.workspaceId }
  switch (request.intent) {
    case 'stop':
      return stopWorkspaceBot(db, actor, request.botUserId)
    case 'reissue':
      return reissueWorkspaceBotCredential(db, actor, request.botUserId)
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
