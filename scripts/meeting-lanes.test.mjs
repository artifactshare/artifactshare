import assert from 'node:assert/strict'
import test from 'node:test'
import {
  aimAt,
  lanesOf,
  lineAt,
} from '../apps/meeting-recorder/app/src/lanes.ts'

const HOUR = 3600
const line = (speaker, start, end) => ({
  source: speaker === null ? 'mic' : 'system',
  speaker,
  start,
  end,
  text: `${start}`,
})
const nameOf = ({ speaker }) =>
  speaker === null ? 'me' : ['Sato', 'Suzuki', 'Sato'][speaker]

test('the lanes start with the user, and voices with one name share a lane', () => {
  const lanes = lanesOf(
    [line(1, 0, 5), line(0, 10, 15), line(null, 20, 25), line(2, 30, 35)],
    nameOf,
  )
  assert.deepEqual(
    lanes.map(({ name, spans }) => [name, spans.length]),
    [
      ['me', 1],
      ['Sato', 2],
      ['Suzuki', 1],
    ],
  )
})

test('lines said in one breath are one span', () => {
  const [lane] = lanesOf(
    [line(null, 0, 5), line(null, 6, 9), line(null, 20, 22)],
    nameOf,
  )
  assert.deepEqual(lane.spans, [
    { start: 0, end: 9 },
    { start: 20, end: 22 },
  ])
})

test('pointing into a line plays it from its start', () => {
  const said = line(0, 100, 120)
  assert.deepEqual(aimAt(112, [said], HOUR), { at: 100, segment: said })
})

test('pointing just before a line plays that line', () => {
  const said = line(0, 100, 120)
  assert.deepEqual(aimAt(90, [said], HOUR), { at: 100, segment: said })
})

test('pointing into a long line or a long silence plays from that point', () => {
  const said = line(0, 100, 400)
  assert.deepEqual(aimAt(300, [said], HOUR), { at: 300, segment: said })
  assert.deepEqual(aimAt(10, [said], HOUR), { at: 10, segment: undefined })
})

test('a player that stops a little short of a line is on that line', () => {
  const lines = [line(0, 0, 5), line(1, 10, 15)]
  assert.equal(lineAt(9.98, lines), lines[1])
  assert.equal(lineAt(9, lines), lines[0])
})
