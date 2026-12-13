import { parseSubmission, report } from '@conform-to/react/future'
import { data } from 'react-router'
import type { z } from 'zod'
import type { TKey } from '~/i18n/messages'
import type { BotCreateReply } from '~/lib/bot-form'
import { validateForm } from '~/lib/forms'
import type { createWorkspaceBot } from '~/modules/membership'

type CreateWorkspaceBotResult = Awaited<ReturnType<typeof createWorkspaceBot>>

type Refusal =
  | Exclude<
      CreateWorkspaceBotResult,
      { kind: 'ok' | 'already-created' }
    >['kind']
  | 'feature-not-available'

const REFUSAL_STATUS: Record<Refusal, number> = {
  forbidden: 403,
  'feature-not-available': 403,
  'bot-name-invalid': 400,
  'bot-name-taken': 409,
  'bot-role-invalid': 400,
  'bot-destination-invalid': 400,
  'bot-limit-reached': 409,
  'bot-conflict': 409,
}

const FIELD_REFUSALS: Partial<Record<Refusal, [string, TKey]>> = {
  'bot-name-invalid': ['name', 'team.bots.error.bot-name-invalid'],
  'bot-name-taken': ['name', 'team.bots.error.bot-name-taken'],
  'bot-destination-invalid': [
    'projectId',
    'team.bots.error.bot-destination-invalid',
  ],
  'bot-role-invalid': ['role', 'project.bots.error.bot-role-invalid'],
}

function reply(body: BotCreateReply, status: number) {
  return data(body, { status })
}

export async function submitBotCreate<Bot extends { name: string }>(
  form: FormData,
  schema: z.ZodType<Bot> & { shape: object },
  create: (
    bot: Bot,
  ) => Promise<CreateWorkspaceBotResult | { kind: 'feature-not-available' }>,
) {
  if (form.get('intent') !== 'create')
    return reply({ ok: false, code: 'invalid-body', intent: '' }, 400)
  const submission = parseSubmission(form)
  const { error, value } = validateForm(schema, submission.payload)
  if (!value)
    return reply(
      { intent: 'create', result: report(submission, { error }) },
      400,
    )
  const result = await create(value)
  if (result.kind === 'ok') {
    const { kind, ...created } = result
    return reply(
      { ok: true, code: kind, intent: 'create', name: value.name, ...created },
      200,
    )
  }
  if (result.kind === 'already-created') {
    const { kind, ...existing } = result
    return reply({ ok: true, code: kind, intent: 'create', ...existing }, 200)
  }
  const status = REFUSAL_STATUS[result.kind]
  const field = FIELD_REFUSALS[result.kind]
  if (field && field[0] in schema.shape)
    return reply(
      {
        intent: 'create',
        result: report(submission, {
          error: { fieldErrors: { [field[0]]: [field[1]] } },
        }),
      },
      status,
    )
  return reply({ ok: false, code: result.kind, intent: 'create' }, status)
}
