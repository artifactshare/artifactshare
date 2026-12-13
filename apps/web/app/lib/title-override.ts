import { z } from 'zod'
import type { TKey } from '~/i18n/messages'
import { MAX_TITLE_OVERRIDE_LENGTH } from '~/lib/product-contracts'
import { characterCount } from '~/lib/text-length'

export const titleOverrideValue = z
  .string()
  .nullable()
  .transform((value) => value?.trim() || null)
  .refine(
    (value) =>
      value === null || characterCount(value) <= MAX_TITLE_OVERRIDE_LENGTH,
    { error: 'form.tooLong' satisfies TKey },
  )

export async function saveTitleOverride(
  shareableId: string,
  value: string,
): Promise<boolean> {
  const trimmed = value.trim()
  const response = await fetch(
    `/api/shareables/${encodeURIComponent(shareableId)}`,
    {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ titleOverride: trimmed === '' ? null : trimmed }),
    },
  )
  return response.ok
}
