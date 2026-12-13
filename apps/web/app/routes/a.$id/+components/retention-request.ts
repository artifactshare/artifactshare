import type { FormError } from '@conform-to/react/future'
import { z } from 'zod'
import type { TKey } from '~/i18n/messages'
import {
  requestFailure,
  requestJson,
  type RequestFailure,
} from '~/lib/json-request'
import type { RetentionResponse } from '~/routes/api.shareables.$id.retention'

const INVALID_COUNT = 'vw.retentionInvalid' satisfies TKey

export const RETENTION_CHANGED: Partial<FormError<TKey[]>> = {
  formErrors: ['vw.retentionChanged'],
}

export type RetentionMode = 'all' | 'limited'

export type RetentionPreview = {
  count: number
  proposed: number | null
  snapshot: string
}

function wholeCount(count: string | undefined): number | null {
  const value = /^\d+$/.test(count ?? '') ? Number(count) : 0
  return Number.isSafeInteger(value) && value >= 1 ? value : null
}

export const retentionFormSchema = z
  .object({
    mode: z.enum(['all', 'limited']),
    count: z.string().optional(),
  })
  .superRefine(({ mode, count }, ctx) => {
    if (mode === 'limited' && wholeCount(count) === null)
      ctx.addIssue({ code: 'custom', path: ['count'], message: INVALID_COUNT })
  })

export function proposedRetention({
  mode,
  count,
}: z.output<typeof retentionFormSchema>): number | null {
  return mode === 'all' ? null : wholeCount(count)
}

export type RetentionReply =
  | { kind: 'saved' }
  | ({ kind: 'preview' } & RetentionPreview)
  | { kind: 'failed'; failure: RequestFailure }

export async function saveRetention(
  artifactId: string,
  retainVersions: number | null,
  confirmed: RetentionPreview | null,
): Promise<RetentionReply> {
  const reply = await requestJson(
    `/api/shareables/${encodeURIComponent(artifactId)}/retention`,
    'POST',
    {
      operation: 'save',
      retain_versions: confirmed ? confirmed.proposed : retainVersions,
      ...(confirmed ? { snapshot: confirmed.snapshot } : {}),
    },
  )
  if (reply === 'offline') return { kind: 'failed', failure: reply }
  const body = reply.body as RetentionResponse | null
  if (reply.status === 409 && body?.kind === 'preview') {
    const { count, proposed, snapshot } = body
    return { kind: 'preview', count, proposed, snapshot }
  }
  if (reply.ok && body?.kind === 'saved') return { kind: 'saved' }
  return { kind: 'failed', failure: requestFailure(reply) }
}

export function retentionError(
  failure: RequestFailure,
): Partial<FormError<TKey[]>> {
  if (failure === 'offline') return { formErrors: ['form.offline'] }
  if (failure.status === 401) return { formErrors: ['vw.retentionSignedOut'] }
  if (failure.status === 403 || failure.status === 404)
    return { formErrors: ['vw.retentionForbidden'] }
  if (failure.status === 400 || failure.status === 415)
    return { formErrors: ['vw.retentionRejected'] }
  return { formErrors: ['vw.retentionFailed'] }
}
