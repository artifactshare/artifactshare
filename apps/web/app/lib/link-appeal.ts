import type { FormError } from '@conform-to/react/future'
import { z } from 'zod'
import type { TKey } from '~/i18n/messages'
import { sendJson, type RequestFailure } from '~/lib/json-request'
import { characterCount } from '~/lib/text-length'

export const LINK_APPEAL_MESSAGE_MAX = 1000

export type LinkAppealState = {
  sentAt: string | null
  againAt: string | null
}

const REQUIRED = 'visibilityDialog.link.appealRequired' satisfies TKey
export const LINK_APPEAL_COOLDOWN =
  'visibilityDialog.link.appealCooldown' satisfies TKey

export function linkAppealLength(input: string): number {
  return characterCount(input.trim())
}

export const linkAppealFormSchema = z.object({
  message: z
    .string({ error: REQUIRED })
    .trim()
    .min(1, { error: REQUIRED })
    .refine((message) => characterCount(message) <= LINK_APPEAL_MESSAGE_MAX, {
      error: 'form.tooLong' satisfies TKey,
    }),
})

export function sendLinkAppeal(
  shareableId: string,
  message: string,
): Promise<RequestFailure | null> {
  return sendJson(
    `/api/shareables/${encodeURIComponent(shareableId)}/appeal`,
    'POST',
    { message },
  )
}

export function linkAppealOutcome(
  failure: RequestFailure | null,
): 'sent' | Partial<FormError<TKey[]>> {
  if (failure === null) return 'sent'
  if (failure === 'offline') return { formErrors: ['form.offline'] }
  if (failure.code === 'appeal-cooldown')
    return { formErrors: [LINK_APPEAL_COOLDOWN] }
  if (failure.code === 'invalid-appeal')
    return {
      fieldErrors: { message: ['visibilityDialog.link.appealInvalid'] },
    }
  if (failure.code === 'not-suspended')
    return { formErrors: ['visibilityDialog.link.appealNotSuspended'] }
  if (failure.status === 401)
    return { formErrors: ['visibilityDialog.link.appealSignedOut'] }
  if (failure.status === 403 || failure.status === 404)
    return { formErrors: ['visibilityDialog.link.appealUnavailable'] }
  return { formErrors: ['visibilityDialog.link.appealError'] }
}

export function linkAppealAgainAt(
  failure: RequestFailure | null,
): string | null {
  if (failure === null || failure === 'offline') return null
  const againAt = failure.details?.againAt
  return typeof againAt === 'string' && !Number.isNaN(Date.parse(againAt))
    ? againAt
    : null
}
