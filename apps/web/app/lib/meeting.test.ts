import { expect, test } from 'vitest'
import { recordingClock } from './meeting'

test.each([
  [0, '0:00'],
  [59.9, '0:59'],
  [754, '12:34'],
  [3671, '1:01:11'],
])('%s seconds read as %s', (seconds, clock) => {
  expect(recordingClock(seconds)).toBe(clock)
})
