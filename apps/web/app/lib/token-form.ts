import { z } from 'zod'
import type { TKey } from '~/i18n/messages'
import { createRequestKeySchema } from './create-request-key'

export const MAX_TOKEN_NAME_LENGTH = 100

const required = { error: 'team.tokens.nameRequired' satisfies TKey }

export const tokenFormSchema = z.object({
  name: z
    .string(required)
    .trim()
    .min(1, required)
    .max(MAX_TOKEN_NAME_LENGTH, {
      error: 'team.tokens.nameTooLong' satisfies TKey,
    }),
  idempotencyKey: createRequestKeySchema,
})
