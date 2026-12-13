import type { FormError } from '@conform-to/react/future'
import { z } from 'zod'
import type { TKey } from '~/i18n/messages'
import { sendJson, type RequestFailure } from '~/lib/json-request'
import { MAX_TITLE_OVERRIDE_LENGTH } from '~/lib/product-contracts'
import { characterCount, clipCodePoints } from '~/lib/text-length'

const TOO_LONG = 'form.tooLong' satisfies TKey

export function titleLength(input: string): number {
  return characterCount(input.trim())
}

export function titleCountVisible(length: number): boolean {
  return length > MAX_TITLE_OVERRIDE_LENGTH - 40
}

export function clipTitleOverride(input: string): string | null {
  return clipCodePoints(input, MAX_TITLE_OVERRIDE_LENGTH) || null
}

export const titleOverrideValue = z
  .string()
  .nullable()
  .transform((value) => value?.trim() || null)
  .refine(
    (value) =>
      value === null || characterCount(value) <= MAX_TITLE_OVERRIDE_LENGTH,
    { error: TOO_LONG },
  )

export const titleOverrideFormSchema = z.object({
  title: z
    .string()
    .optional()
    .transform((value) => value ?? null)
    .pipe(titleOverrideValue),
})

export type StoredTitle = {
  titleOverride: string | null
  derivedTitle: string | null
}

export function titleOverrideUnchanged(
  next: string | null,
  stored: StoredTitle,
): boolean {
  const override = stored.titleOverride?.trim() || null
  if (next === override) return true
  return override === null && next === (stored.derivedTitle?.trim() || null)
}

export function saveTitleOverride(
  shareableId: string,
  title: string | null,
): Promise<RequestFailure | null> {
  return sendJson(
    `/api/shareables/${encodeURIComponent(shareableId)}`,
    'PATCH',
    { titleOverride: title },
  )
}

export function titleOverrideError(
  failure: RequestFailure,
): Partial<FormError<TKey[]>> {
  if (failure === 'offline') return { formErrors: ['form.offline'] }
  if (failure.code === 'title-too-long')
    return { fieldErrors: { title: [TOO_LONG] } }
  if (failure.code === 'invalid-title-override')
    return { fieldErrors: { title: ['titleForm.invalid'] } }
  if (failure.status === 401) return { formErrors: ['titleForm.signedOut'] }
  if (failure.status === 403) return { formErrors: ['titleForm.forbidden'] }
  if (failure.status === 404) return { formErrors: ['titleForm.notFound'] }
  return { formErrors: ['titleForm.failed'] }
}
