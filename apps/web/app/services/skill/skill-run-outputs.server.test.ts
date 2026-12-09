import { expect, test } from 'vitest'
import { r2OnMemory } from '~/test/r2-on-memory'
import {
  putSkillRunOutput,
  readSkillRunOutput,
  sweepExpiredSkillRunOutputs,
} from './skill-run-outputs.server'

const NOW = Date.parse('2026-12-09T10:00:00.000Z')
const DAY = 24 * 60 * 60 * 1000
const RUN_ID = '0f8fad5b-d9cb-469f-a165-70867728950e'

async function stored(bucket: R2Bucket, index = 0, now = NOW) {
  return await putSkillRunOutput(bucket, {
    runId: RUN_ID,
    index,
    userId: 'u1',
    name: 'report.md',
    bytes: new TextEncoder().encode('# Report\n'),
    now,
  })
}

test('an output ref reads back for the user who ran the script, for 24 hours', async () => {
  const bucket = r2OnMemory()
  const ref = await stored(bucket)

  const read = await readSkillRunOutput(bucket, ref, 'u1', NOW + DAY - 1)

  expect(ref).toBe(`out_${RUN_ID}_0`)
  expect(read).toMatchObject({ kind: 'ok', name: 'report.md' })
  expect(new TextDecoder().decode((read as { bytes: ArrayBuffer }).bytes)).toBe(
    '# Report\n',
  )
  await expect(
    readSkillRunOutput(bucket, ref, 'u1', NOW + DAY),
  ).resolves.toEqual({ kind: 'expired' })
})

test('an output ref is not found for another user or in another shape', async () => {
  const bucket = r2OnMemory()
  const ref = await stored(bucket)

  await expect(readSkillRunOutput(bucket, ref, 'u2', NOW)).resolves.toEqual({
    kind: 'not-found',
  })
  for (const other of [
    `out_${RUN_ID}_1`,
    `out_${RUN_ID}_0/../1`,
    'skill-runs/x/0',
    '',
  ])
    await expect(readSkillRunOutput(bucket, other, 'u1', NOW)).resolves.toEqual(
      { kind: 'not-found' },
    )
})

test('the sweep deletes only outputs past their expiry', async () => {
  const bucket = r2OnMemory()
  const old = await stored(bucket, 0, NOW - DAY - 1)
  const fresh = await stored(bucket, 1, NOW)

  await expect(sweepExpiredSkillRunOutputs(bucket, NOW)).resolves.toBe(1)

  await expect(readSkillRunOutput(bucket, old, 'u1', 0)).resolves.toEqual({
    kind: 'not-found',
  })
  await expect(
    readSkillRunOutput(bucket, fresh, 'u1', NOW),
  ).resolves.toMatchObject({ kind: 'ok' })
})
