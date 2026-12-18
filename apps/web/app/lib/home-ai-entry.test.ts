import { describe, expect, test } from 'vitest'
import { homeAiEntryBucket, inHomeAiEntryHoldout } from './home-ai-entry'

describe('home AI entry holdout', () => {
  test.each([
    ['', 14],
    ['a', 45],
    ['user-1', 11],
    ['owner-1', 59],
    ['u_9f3kQ2', 12],
    ['山田', 44],
  ])(
    'buckets %j as FNV-1a 32-bit of the salted id mod 100',
    (userId, bucket) => {
      expect(homeAiEntryBucket(userId)).toBe(bucket)
    },
  )

  test('holds out buckets 0 to 19', () => {
    expect(inHomeAiEntryHoldout('user-1')).toBe(true)
    expect(inHomeAiEntryHoldout('owner-1')).toBe(false)
  })

  test('holds out about a fifth of users', () => {
    const held = Array.from({ length: 10_000 }, (_, i) => `user-${i}`).filter(
      inHomeAiEntryHoldout,
    ).length
    expect(held).toBe(2006)
  })
})
