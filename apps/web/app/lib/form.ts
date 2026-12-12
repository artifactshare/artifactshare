import type { z } from 'zod'

export function isFormSubmission(request: Request) {
  const type = request.headers.get('Content-Type') ?? ''
  return (
    type.startsWith('application/x-www-form-urlencoded') ||
    type.startsWith('multipart/form-data')
  )
}

export function stringValue(value: FormDataEntryValue | null): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

function firstFields(form: FormData): Record<string, FormDataEntryValue> {
  const fields: Record<string, FormDataEntryValue> = {}
  for (const [key, value] of form) {
    if (!(key in fields)) fields[key] = value
  }
  return fields
}

export function parseForm<T>(form: FormData, schema: z.ZodType<T>): T | null {
  const parsed = schema.safeParse(firstFields(form))
  return parsed.success ? parsed.data : null
}

export async function parseFormBody<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<T | null> {
  return parseForm(await request.formData(), schema)
}
