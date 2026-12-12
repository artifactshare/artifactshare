import {
  removeBotProjectRole,
  cancelWorkspaceBot,
  createWorkspaceBot,
  listWorkspaceBots,
  reissueWorkspaceBotCredential,
  stopWorkspaceBot,
  transferBotOwnership,
} from '~/modules/membership'
import { data } from 'react-router'
import { z } from 'zod'
import {
  confirmationResult,
  runConfirmedMutation,
} from '~/lib/settings-confirmation'
import { isFlagOn } from '~/lib/feature-flags.server'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { assertNever } from '~/lib/assert-never'
import { botCreateFormSchema } from '~/lib/bot-form'
import { isFormSubmission } from '~/lib/form'
import { submitBotCreate } from '../../+lib/bot-create.server'
import { requireSettingsAdminPage } from '../+lib/settings-admin.server'
import BotsPage, { type BotsLoaderData } from '../+components/bots-page'
import type { Route } from './+types/bots'
import { pageTitleMeta } from '~/lib/page-title'

// React Router passes loaderData only to a default export declared here.
export default BotsPage

export async function loader({
  context,
}: Route.LoaderArgs): Promise<BotsLoaderData> {
  requireSettingsAdminPage(context)
  const user = requireUser(context)
  const db = createDb()
  const [bots, botCreationEnabled] = await Promise.all([
    listWorkspaceBots(db, user),
    isFlagOn('bot-members', { workspaceId: user.workspaceId }),
  ])
  return {
    bots,
    botCreationEnabled,
    currentUser: { id: user.id, name: user.name, email: user.email },
  }
}

async function botRequestBody(request: {
  json: () => Promise<unknown>
}): Promise<Record<string, unknown>> {
  const body: unknown = await request.json().catch(() => null)
  return isObject(body) ? body : {}
}

function isObject(value: unknown): value is Record<string, unknown> {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

const BotRequestSchema = z.discriminatedUnion('intent', [
  z.object({
    intent: z.literal('remove-project'),
    botUserId: z.string().min(1),
    projectId: z.string().min(1),
  }),
  z.object({
    intent: z.literal('transfer-owner'),
    botUserId: z.string().min(1),
    ownerUserId: z.string().min(1),
  }),
  z.object({
    intent: z.enum(['stop', 'cancel', 'reissue']),
    botUserId: z.string().min(1),
  }),
])

function isConfirmation(intent: unknown) {
  return (
    intent === 'stop' ||
    intent === 'cancel' ||
    intent === 'reissue' ||
    intent === 'remove-project' ||
    intent === 'transfer-owner'
  )
}

export async function clientAction({
  request,
  serverAction,
}: Route.ClientActionArgs) {
  if (isFormSubmission(request)) return serverAction()
  const body = await botRequestBody(request.clone())
  return isConfirmation(body?.intent)
    ? confirmationResult(body.intent, serverAction)
    : serverAction()
}

export async function action({ request, context }: Route.ActionArgs) {
  requireSettingsAdminPage(context)
  if (request.method !== 'POST')
    return data(
      { ok: false, code: 'method-not-allowed', intent: '' },
      { status: 405 },
    )
  if (isFormSubmission(request))
    return createBot(context, await request.formData())
  const body = await botRequestBody(request)
  const intent = typeof body.intent === 'string' ? body.intent : ''
  const submit = () => submitBotForm(context, body, intent)
  return isConfirmation(intent) ? runConfirmedMutation(submit) : submit()
}

function createBot(context: Route.ActionArgs['context'], form: FormData) {
  const user = requireUser(context)
  const actor = { id: user.id, workspaceId: user.workspaceId }
  return submitBotCreate(form, botCreateFormSchema, async (bot) =>
    (await isFlagOn('bot-members', { workspaceId: user.workspaceId }))
      ? createWorkspaceBot(createDb(), actor, bot)
      : { kind: 'feature-not-available' as const },
  )
}

async function submitBotForm(
  context: Route.ActionArgs['context'],
  body: Record<string, unknown>,
  intent: string,
) {
  const user = requireUser(context)
  const fail = (code: string, status: number) =>
    data({ ok: false as const, code, intent }, { status })
  const db = createDb()
  const actor = { id: user.id, workspaceId: user.workspaceId }
  const submit = () => {
    const parsed = BotRequestSchema.safeParse(body)
    if (!parsed.success) return { kind: 'invalid-body' } as const
    const request = parsed.data
    switch (request.intent) {
      case 'remove-project': {
        const { intent: _intent, ...target } = request
        return removeBotProjectRole(db, actor, target)
      }
      case 'transfer-owner': {
        const { intent: _intent, ...target } = request
        return transferBotOwnership(db, actor, target)
      }
      case 'stop':
        return stopWorkspaceBot(db, actor, request.botUserId)
      case 'cancel':
        return cancelWorkspaceBot(db, actor, request.botUserId)
      case 'reissue':
        return reissueWorkspaceBotCredential(db, actor, request.botUserId)
      default:
        return assertNever(request)
    }
  }
  const result = await submit()
  if (result.kind === 'ok') {
    const { kind, ...payload } = result
    return data(
      { ok: true as const, code: kind, intent, ...payload },
      { status: 200 },
    )
  }
  const code = result.kind
  if (code === 'forbidden') return fail(code, 403)
  if (code === 'not-found') return fail(code, 404)
  if (
    ['bot-conflict', 'bot-stopped', 'bot-used', 'bot-limit-reached'].includes(
      code,
    )
  )
    return fail(code, 409)
  return fail(code, 400)
}

export const meta = pageTitleMeta('team.bots')
