import { z } from 'zod'
import type { TKey } from '~/i18n/messages'
import { characterCount } from '~/lib/text-length'

export const LINK_APPEAL_MESSAGE_MAX = 1000

const REQUIRED = 'visibilityDialog.link.appealRequired' satisfies TKey

export const linkAppealFormSchema = z.object({
  message: z
    .string({ error: REQUIRED })
    .trim()
    .min(1, { error: REQUIRED })
    .refine((message) => characterCount(message) <= LINK_APPEAL_MESSAGE_MAX, {
      error: 'form.tooLong' satisfies TKey,
    }),
})
