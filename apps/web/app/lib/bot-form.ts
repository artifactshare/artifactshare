import type { Submission, SubmissionResult } from '@conform-to/react/future'
import { z } from 'zod'
import type { TKey } from '~/i18n/messages'
import { parseBotDisplayName, type BotNameIssue } from './bot-account'
import { createRequestKeySchema } from './create-request-key'
import { interruptedReport } from './interrupted-submission'
import type { ProjectShareRole } from './shareable-types'

const NAME_ISSUES = {
  required: 'team.bots.add.nameRequired',
  'too-long': 'team.bots.add.nameTooLong',
  'invalid-characters': 'team.bots.add.nameInvalidCharacters',
} as const satisfies Record<BotNameIssue, TKey>

const botNameSchema = z
  .string({ error: NAME_ISSUES.required })
  .transform((input, ctx) => {
    const parsed = parseBotDisplayName(input)
    if ('name' in parsed) return parsed.name
    ctx.issues.push({
      code: 'custom',
      input,
      message: NAME_ISSUES[parsed.issue],
    })
    return z.NEVER
  })

export const botCreateFormSchema = z.object({
  name: botNameSchema,
  projectId: z.string({
    error: 'team.bots.add.projectRequired' satisfies TKey,
  }),
  idempotencyKey: createRequestKeySchema,
})

export const projectBotCreateFormSchema = z.object({
  name: botNameSchema,
  role: z.enum(['contributor', 'viewer'], {
    error: 'project.bots.error.bot-role-invalid' satisfies TKey,
  }),
  idempotencyKey: createRequestKeySchema,
})

export type BotCreateReply =
  | { intent: 'create'; result: SubmissionResult<TKey[]> }
  | { ok: false; code: string; intent: string }
  | {
      ok: true
      code: 'ok'
      intent: 'create'
      name: string
      token: string
      botUserId: string
      email: string
    }
  | {
      ok: true
      code: 'already-created'
      intent: 'create'
      name: string
      botUserId: string
      email: string
      projects: { name: string; role: ProjectShareRole }[]
    }

export function botCreateInterrupted(submission: Submission): BotCreateReply {
  return {
    intent: 'create',
    result: interruptedReport(submission, 'settings.createInterrupted'),
  }
}
