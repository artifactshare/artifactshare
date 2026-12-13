import { expect, test } from 'vitest'
import { stringValue } from './form'

test('stringValue keeps only non-empty strings', () => {
  expect(stringValue('a')).toBe('a')
  expect(stringValue('')).toBeNull()
  expect(stringValue(null)).toBeNull()
  expect(stringValue(new File([], 'f.txt'))).toBeNull()
})
