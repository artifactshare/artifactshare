import { z } from 'zod'
import type { TKey } from '~/i18n/messages'
import { characterCount } from '~/lib/text-length'

export const LINK_REPORT_REASONS = [
  'phishing',
  'malware',
  'impersonation',
  'other',
] as const

export type LinkReportReason = (typeof LINK_REPORT_REASONS)[number]

export const LINK_REPORT_NOTE_MAX = 500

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
    .refine((note) => characterCount(note) <= LINK_REPORT_NOTE_MAX, {
      error: 'form.tooLong' satisfies TKey,
    })
    .optional()
    .transform((note) => note?.trim() || null),
}

export const linkReportSchema = z.strictObject(linkReportFields)
