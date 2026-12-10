import { DatabaseSync, type SQLInputValue } from 'node:sqlite'
import { afterEach, expect, test, vi } from 'vitest'
import { skillRunLimits } from '../app/services/skill/skill-run-policy.server'
import type { SkillRunnerEnv } from './skill-runner'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {
    ctx: DurableObjectState
    env: unknown

    constructor(ctx: DurableObjectState, env: unknown) {
      this.ctx = ctx
      this.env = env
    }
  },
}))

const { SkillRunGate } = await import('./skill-run-gate')

function sqlOnSqlite(db: DatabaseSync) {
  return {
    exec(query: string, ...bindings: SQLInputValue[]) {
      if (bindings.length === 0 && query.trim().includes(';\n')) {
        db.exec(query)
        return { toArray: () => [] }
      }
      const statement = db.prepare(query)
      const rows =
        statement.columns().length > 0
          ? statement.all(...bindings)
          : (statement.run(...bindings), [])
      return { toArray: () => rows }
    },
  }
}

function gate() {
  const ctx = { storage: { sql: sqlOnSqlite(new DatabaseSync(':memory:')) } }
  return new SkillRunGate(
    ctx as unknown as DurableObjectState,
    {} as SkillRunnerEnv,
  )
}

let runs = 0
function admit(
  target: InstanceType<typeof SkillRunGate>,
  userId: string,
  limits = skillRunLimits('free'),
  inputKey = `input-${(runs += 1)}`,
) {
  return target.admit({ runId: `run-${runs}`, userId, inputKey, limits })
}

afterEach(() => {
  vi.useRealTimers()
})

test("a user's third run waits for one of their slots and takes the slot released", async () => {
  const target = gate()
  const team = skillRunLimits('team')
  const first = await admit(target, 'u1', team)
  const second = await admit(target, 'u1', team)
  expect([first, second]).toMatchObject([
    { kind: 'admitted', slot: 0 },
    { kind: 'admitted', slot: 1 },
  ])

  let third: Awaited<ReturnType<typeof admit>> | null = null
  const waiting = admit(target, 'u1', team).then((result) => {
    third = result
  })
  await expect(admit(target, 'u2', team)).resolves.toMatchObject({
    kind: 'admitted',
    slot: 2,
  })
  expect(third).toBeNull()

  target.release({
    slot: 0,
    runId: 'run-1',
    held: [{ size: 'lite', ms: 300 }],
  })
  await waiting
  expect(third).toMatchObject({ kind: 'admitted', slot: 0 })
})

test('a full workspace answers busy once the queue wait runs out', async () => {
  const target = gate()
  const limits = skillRunLimits('free', { queueWaitMs: 50 })
  await admit(target, 'u1', limits)
  await admit(target, 'u2', limits)
  const before = Date.now()

  const refused = await admit(target, 'u3', limits)

  expect(refused).toMatchObject({ kind: 'refused', refusal: { code: 'busy' } })
  const { retryAt } = (refused as { refusal: { retryAt: number } }).refusal
  expect(retryAt).toBeGreaterThanOrEqual(before + 100)
})

test('bills each attempt of a run to the month and refuses runs once the quota is used', async () => {
  const target = gate()
  const limits = skillRunLimits('free', { monthlyLiteSeconds: 6 })
  const admitted = await admit(target, 'u1', limits)
  expect(admitted).toMatchObject({ kind: 'admitted', slot: 0 })

  expect(
    target.release({
      slot: 0,
      runId: `run-${runs}`,
      held: [
        { size: 'lite', ms: 1500 },
        { size: 'basic', ms: 900 },
      ],
    }),
  ).toBe(6)

  await expect(admit(target, 'u1', limits)).resolves.toMatchObject({
    kind: 'refused',
    refusal: { code: 'quota-exceeded' },
  })
})

test('refuses a user past the call rate and the same input past its repeat limit', async () => {
  const target = gate()
  const limits = skillRunLimits('team', {
    callsPerMinute: 2,
    sameInputRuns: 1,
  })
  await expect(admit(target, 'u1', limits, 'same')).resolves.toMatchObject({
    kind: 'admitted',
  })
  await expect(admit(target, 'u2', limits, 'same')).resolves.toMatchObject({
    kind: 'refused',
    refusal: { code: 'repeated' },
  })
  await admit(target, 'u1', limits)
  await expect(admit(target, 'u1', limits)).resolves.toMatchObject({
    kind: 'refused',
    refusal: { code: 'rate-limited' },
  })
})

test('takes back a slot whose run never released it once its lease ends', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(Date.parse('2026-12-09T10:00:00.000Z'))
  const target = gate()
  const limits = skillRunLimits('free', { queueWaitMs: 0 })
  await admit(target, 'u1', limits)
  await admit(target, 'u2', limits)
  await expect(admit(target, 'u3', limits)).resolves.toMatchObject({
    kind: 'refused',
    refusal: { code: 'busy' },
  })

  vi.setSystemTime(Date.parse('2026-12-09T10:03:01.000Z'))

  await expect(admit(target, 'u3', limits)).resolves.toMatchObject({
    kind: 'admitted',
    slot: 0,
  })
})
