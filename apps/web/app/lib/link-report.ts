import type { FormError } from '@conform-to/react/future'
import { z } from 'zod'
import type { TKey } from '~/i18n/messages'
import { sendJson, type RequestFailure } from '~/lib/json-request'
import { characterCount } from '~/lib/text-length'

export const LINK_REPORT_REASONS = [
  'phishing',
  'malware',
  'impersonation',
  'other',
] as const

export type LinkReportReason = (typeof LINK_REPORT_REASONS)[number]

export const LINK_REPORT_NOTE_MAX = 500

export function linkReportNoteLength(input: string): number {
  return characterCount(input.trim())
}

export function isLinkReportReason(value: unknown): value is LinkReportReason {
  return (
    typeof value === 'string' &&
    (LINK_REPORT_REASONS as readonly string[]).includes(value)
  )
}

const linkReportFields = {
  reason: z.enum(LINK_REPORT_REASONS, {
    error: 'vw.linkSafety.reasonRequired' satisfies TKey,
  }),
  note: z
    .string()
    .optional()
    .transform((note) => note?.trim() || null)
    .refine(
      (note) => note === null || characterCount(note) <= LINK_REPORT_NOTE_MAX,
      { error: 'form.tooLong' satisfies TKey },
    ),
}

export const linkReportSchema = z.strictObject(linkReportFields)

export const linkReportFormSchema = z.object(linkReportFields)

export function sendLinkReport(
  shareableId: string,
  { reason, note }: z.output<typeof linkReportFormSchema>,
): Promise<RequestFailure | null> {
  return sendJson(
    `/api/shareables/${encodeURIComponent(shareableId)}/report`,
    'POST',
    { reason, note: note ?? undefined },
  )
}

export function linkReportError(
  failure: RequestFailure,
): Partial<FormError<TKey[]>> {
  if (failure === 'offline') return { formErrors: ['form.offline'] }
  if (failure.status === 400)
    return { formErrors: ['vw.linkSafety.reportInvalid'] }
  if (failure.status === 403)
    return { formErrors: ['vw.linkSafety.reportForbidden'] }
  if (failure.status === 404)
    return { formErrors: ['vw.linkSafety.reportNotFound'] }
  if (failure.status === 429)
    return { formErrors: ['vw.linkSafety.reportRateLimited'] }
  return { formErrors: ['vw.linkSafety.reportError'] }
}
