import { describe, expect, test } from 'vitest'
import { z } from 'zod'
import { decodeJsonCursor, encodeJsonCursor } from './json-cursor'

const Schema = z.strictObject({ query: z.string(), id: z.string() })

describe('json cursor', () => {
  test('round-trips non-Latin-1 text', () => {
    const cursor = { query: '資料 🚀', id: 'a1' }
    const raw = encodeJsonCursor(cursor)
    expect(raw).toMatch(/^[A-Za-z0-9_-]+$/)
    expect(decodeJsonCursor(raw, Schema)).toEqual(cursor)
  })

  test('rejects malformed, oversized and non-UTF-8 input', () => {
    expect(decodeJsonCursor('not base64!', Schema)).toBeUndefined()
    expect(decodeJsonCursor('a'.repeat(2049), Schema)).toBeUndefined()
    expect(decodeJsonCursor('_w', Schema)).toBeUndefined()
    expect(
      decodeJsonCursor(encodeJsonCursor('x').slice(0, -1), Schema),
    ).toBeUndefined()
  })

  test('rejects a cursor whose shape the schema rejects', () => {
    expect(decodeJsonCursor(encodeJsonCursor('x'), Schema)).toBeUndefined()
    expect(
      decodeJsonCursor(encodeJsonCursor({ query: 'q', id: 1 }), Schema),
    ).toBeUndefined()
    expect(
      decodeJsonCursor(encodeJsonCursor({ query: 'q' }), Schema),
    ).toBeUndefined()
    expect(
      decodeJsonCursor(
        encodeJsonCursor({ query: 'q', id: 'a', extra: 1 }),
        Schema,
      ),
    ).toBeUndefined()
  })
})
