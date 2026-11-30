import { afterEach, describe, expect, test, vi } from 'vitest'
import { z } from 'zod'
import { encodeBase64Url } from '~/lib/base64url'
import { hmacSha256Base64Url } from '~/lib/hmac'
import { signSlackState, verifySlackState } from './slack-state.server'

const SECRET = 'test-secret'
const schema = z.object({ user_id: z.string().min(1) })

async function forge(body: unknown): Promise<string> {
  const encoded = encodeBase64Url(
    new TextEncoder().encode(JSON.stringify(body)),
  )
  return `${encoded}.${await hmacSha256Base64Url(SECRET, encoded)}`
}

describe('slack signed state', () => {
  afterEach(() => {
    vi.useRealTimers()
  })

  test('round-trips the payload with its nonce', async () => {
    const state = await signSlackState('notify', { user_id: 'u1' }, SECRET)
    const payload = await verifySlackState(state, 'notify', schema, SECRET)
    expect(payload).toMatchObject({ user_id: 'u1' })
    expect(payload?.nonce).toMatch(/.+/)
  })

  test('rejects a state signed with another secret', async () => {
    const state = await signSlackState('notify', { user_id: 'u1' }, 'other')
    expect(await verifySlackState(state, 'notify', schema, SECRET)).toBeNull()
  })

  test('rejects a state for another purpose', async () => {
    const state = await signSlackState('link', { user_id: 'u1' }, SECRET)
    expect(await verifySlackState(state, 'notify', schema, SECRET)).toBeNull()
  })

  test('rejects an expired state', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
    const state = await signSlackState('notify', { user_id: 'u1' }, SECRET)
    vi.setSystemTime(new Date('2026-01-01T00:11:00Z'))
    expect(await verifySlackState(state, 'notify', schema, SECRET)).toBeNull()
  })

  test('rejects signed bodies that fail the schema or are not JSON', async () => {
    const exp = Math.floor(Date.now() / 1000) + 60
    const missingField = await forge({ purpose: 'notify', nonce: 'n', exp })
    const stringExp = await forge({
      purpose: 'notify',
      nonce: 'n',
      exp: String(exp),
      user_id: 'u1',
    })
    const notJson = `abc.${await hmacSha256Base64Url(SECRET, 'abc')}`
    for (const state of [missingField, stringExp, notJson, 'a.b.c', 'nodot']) {
      expect(await verifySlackState(state, 'notify', schema, SECRET)).toBeNull()
    }
  })

  test('throws when the secret is not configured', async () => {
    await expect(
      verifySlackState('a.b', 'notify', schema, undefined),
    ).rejects.toThrow('Missing Slack link state secret')
  })
})
