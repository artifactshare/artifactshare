import type { ZodType } from 'zod'
import { decodeBase64Url, encodeBase64Url } from './base64url'

const MAX_CURSOR_LENGTH = 2048
const ENCODER = new TextEncoder()
const DECODER = new TextDecoder('utf-8', { fatal: true })

export function encodeJsonCursor(value: unknown): string {
  return encodeBase64Url(ENCODER.encode(JSON.stringify(value)))
}

export function decodeJsonCursor<T>(
  raw: string,
  schema: ZodType<T>,
): T | undefined {
  if (raw.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(raw))
    return undefined
  let json: unknown
  try {
    json = JSON.parse(DECODER.decode(decodeBase64Url(raw)))
  } catch {
    return undefined
  }
  const parsed = schema.safeParse(json)
  return parsed.success ? parsed.data : undefined
}
