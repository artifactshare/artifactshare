import { describe, expect, test } from 'vitest'
import { decodeJsonCursor, encodeJsonCursor } from './json-cursor'

describe('json cursor', () => {
  test('round-trips non-Latin-1 text', () => {
    const cursor = { query: '資料 🚀', id: 'a1' }
    const raw = encodeJsonCursor(cursor)
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(decodeJsonCursor(raw)).toEqual(cursor)
  })

  test('rejects malformed, oversized and non-UTF-8 input', () => {
    expect(decodeJsonCursor('not base64!')).toBeUndefined()
    expect(decodeJsonCursor('a'.repeat(2049))).toBeUndefined()
    expect(decodeJsonCursor('_w')).toBeUndefined()
    expect(decodeJsonCursor(encodeJsonCursor('x').slice(0, -1))).toBeUndefined()
  })
})
