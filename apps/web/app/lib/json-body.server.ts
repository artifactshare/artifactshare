import type { z } from 'zod'

export async function readJson(request: Request): Promise<unknown> {
  return await request.json().catch(() => null)
}

export async function readJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
): Promise<T | null> {
  const parsed = schema.safeParse(await readJson(request))
  return parsed.success ? parsed.data : null
}
