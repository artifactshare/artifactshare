import { nanoid } from 'nanoid'
import { z } from 'zod'
import { decodeBase64Url, encodeBase64Url } from '~/lib/base64url'
import { constantTimeEqual, hmacSha256Base64Url } from '~/lib/hmac'

const STATE_TTL_SECONDS = 10 * 60
const ENCODER = new TextEncoder()
const DECODER = new TextDecoder('utf-8', { fatal: true })

export type SlackStatePurpose = 'link' | 'install' | 'notify'

const envelopeSchema = z.object({
  purpose: z.enum(['link', 'install', 'notify']),
  nonce: z.string().min(1),
  exp: z.number(),
})

function requireSecret(secret: string | undefined): string {
  if (!secret) throw new Error('Missing Slack link state secret')
  return secret
}

export async function signSlackState(
  purpose: SlackStatePurpose,
  payload: Record<string, string | undefined>,
  secret: string | undefined,
): Promise<string> {
  const key = requireSecret(secret)
  const body = {
    purpose,
    ...payload,
    nonce: nanoid(12),
    exp: Math.floor(Date.now() / 1000) + STATE_TTL_SECONDS,
  }
  const encoded = encodeBase64Url(ENCODER.encode(JSON.stringify(body)))
  return `${encoded}.${await hmacSha256Base64Url(key, encoded)}`
}

export async function verifySlackState<
  Schema extends z.ZodType<Record<string, unknown>>,
>(
  state: string,
  purpose: SlackStatePurpose,
  schema: Schema,
  secret: string | undefined,
): Promise<(z.infer<Schema> & { nonce: string }) | null> {
  const key = requireSecret(secret)
  const parts = state.split('.')
  if (parts.length !== 2) return null
  const [encoded, sig] = parts as [string, string]
  if (!encoded || !sig) return null
  if (!constantTimeEqual(sig, await hmacSha256Base64Url(key, encoded)))
    return null
  let raw: unknown
  try {
    raw = JSON.parse(DECODER.decode(decodeBase64Url(encoded)))
  } catch {
    return null
  }
  const envelope = envelopeSchema.safeParse(raw)
  if (!envelope.success || envelope.data.purpose !== purpose) return null
  if (envelope.data.exp < Math.floor(Date.now() / 1000)) return null
  const payload = schema.safeParse(raw)
  if (!payload.success) return null
  return { ...payload.data, nonce: envelope.data.nonce }
}
