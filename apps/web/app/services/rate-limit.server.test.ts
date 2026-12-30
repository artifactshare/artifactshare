import { expect, test, vi } from 'vitest'
import { retryDetails, takeRateLimit } from './rate-limit.server'

test('takes one point unless told otherwise and says what happened', async () => {
  const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
  const limit = vi.fn().mockResolvedValue({ success: true })
  expect(await takeRateLimit('cli-user', { limit }, 'u1')).toBe('allowed')
  expect(limit).toHaveBeenLastCalledWith({ key: 'u1' })
  await takeRateLimit('api-v1-app', { limit }, 'u1', 10)
  expect(limit).toHaveBeenLastCalledWith({ key: 'u1', delta: 10 })
  expect(warn).not.toHaveBeenCalled()

  limit.mockResolvedValue({ success: false })
  expect(await takeRateLimit('cli-user', { limit }, 'u1')).toBe('limited')
  expect(warn).toHaveBeenCalledExactlyOnceWith('artifactshare_rate_limited', {
    limit: 'cli-user',
  })

  limit.mockRejectedValue(new Error('counter down'))
  expect(await takeRateLimit('cli-user', { limit }, 'u1')).toBe('unknown')
  expect(await takeRateLimit('cli-user', undefined, 'u1')).toBe('unknown')
})

test('names the time at which to try again', () => {
  expect(retryDetails(0)).toEqual({
    retry_after_seconds: 60,
    retry_at: '1970-01-01T00:01:00.000Z',
  })
})
