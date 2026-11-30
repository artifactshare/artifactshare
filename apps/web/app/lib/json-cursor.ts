import { decodeBase64Url, encodeBase64Url } from './base64url'

const MAX_CURSOR_LENGTH = 2048
const ENCODER = new TextEncoder()
const DECODER = new TextDecoder('utf-8', { fatal: true })

export function encodeJsonCursor(value: unknown): string {
  return encodeBase64Url(ENCODER.encode(JSON.stringify(value)))
}

export function decodeJsonCursor(raw: string): unknown {
  if (raw.length > MAX_CURSOR_LENGTH || !/^[A-Za-z0-9_-]+$/.test(raw))
    return undefined
  try {
    return JSON.parse(DECODER.decode(decodeBase64Url(raw)))
  } catch {
    return undefined
  }
}
