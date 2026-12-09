import { describe, expect, test } from 'vitest'
import { planTier } from '~/lib/plan-tier'
import {
  billedLiteSeconds,
  busyRefusal,
  classifyScriptExit,
  monthOf,
  placeRun,
  screenCall,
  skillRunLimits,
  type GateView,
} from './skill-run-policy.server'

const NOW = Date.parse('2026-12-09T10:00:00.000Z')
const SECOND = 1000
const MINUTE = 60 * SECOND
const free = skillRunLimits('free')

function view(overrides: Partial<GateView> = {}): GateView {
  return {
    sameInputRunTimes: [],
    leases: [],
    monthLiteSeconds: 0,
    ...overrides,
  }
}

describe('limits by plan', () => {
  test.each([
    ['free', 2, 3 * 3600],
    ['plus', 5, 30 * 3600],
    ['team', 20, 300 * 3600],
  ] as const)(
    '%s runs %i scripts at once and %i lite-seconds a month',
    (plan, concurrency, seconds) => {
      const limits = skillRunLimits(planTier(plan))
      expect(limits.workspaceConcurrency).toBe(concurrency)
      expect(limits.monthlyLiteSeconds).toBe(seconds)
      expect(limits).toMatchObject({
        userConcurrency: 2,
        callsPerMinute: 20,
        sameInputRuns: 5,
        sameInputWindowMs: 10 * MINUTE,
        queueWaitMs: 30 * SECOND,
        runTimeoutMs: 60 * SECOND,
        outputMaxBytes: 10 * 1024 * 1024,
        outputMaxFiles: 100,
      })
    },
  )

  test('a test override replaces only the values it names', () => {
    const limits = skillRunLimits('team', { runTimeoutMs: 3 * SECOND })
    expect(limits.runTimeoutMs).toBe(3 * SECOND)
    expect(limits.workspaceConcurrency).toBe(20)
  })
})

describe('call rate', () => {
  test('allows 20 calls a minute per user, then names when the oldest leaves the window', () => {
    const calls = Array.from(
      { length: 19 },
      (_, index) => NOW - 50 * SECOND + index,
    )
    expect(screenCall(calls, free, NOW)).toBeNull()
    expect(screenCall([...calls, NOW - SECOND], free, NOW)).toEqual({
      code: 'rate-limited',
      retryAt: NOW - 50 * SECOND + MINUTE,
    })
  })

  test('forgets calls older than a minute', () => {
    const old = Array.from({ length: 40 }, () => NOW - MINUTE)
    expect(screenCall(old, free, NOW)).toBeNull()
  })
})

describe('placing a run', () => {
  test('admits into the lowest free slot', () => {
    expect(placeRun(view(), 'u1', free, NOW)).toEqual({
      kind: 'admitted',
      slot: 0,
    })
    expect(
      placeRun(view({ leases: [{ slot: 0, userId: 'u2' }] }), 'u1', free, NOW),
    ).toEqual({ kind: 'admitted', slot: 1 })
  })

  test('makes a run wait while the workspace has no free slot', () => {
    const leases = [
      { slot: 0, userId: 'u2' },
      { slot: 1, userId: 'u3' },
    ]
    expect(placeRun(view({ leases }), 'u1', free, NOW)).toEqual({
      kind: 'wait',
    })
    expect(
      placeRun(view({ leases }), 'u1', skillRunLimits('individual'), NOW),
    ).toEqual({ kind: 'admitted', slot: 2 })
  })

  test('makes a user with two running scripts wait while slots are free', () => {
    const leases = [
      { slot: 0, userId: 'u1' },
      { slot: 1, userId: 'u1' },
    ]
    const team = skillRunLimits('team')
    expect(placeRun(view({ leases }), 'u1', team, NOW)).toEqual({
      kind: 'wait',
    })
    expect(placeRun(view({ leases }), 'u2', team, NOW)).toEqual({
      kind: 'admitted',
      slot: 2,
    })
  })

  test('refuses the sixth run of the same input in ten minutes', () => {
    const times = [9, 7, 5, 3, 1].map((minutes) => NOW - minutes * MINUTE)
    expect(
      placeRun(view({ sameInputRunTimes: times.slice(0, 4) }), 'u1', free, NOW),
    ).toEqual({ kind: 'admitted', slot: 0 })
    expect(
      placeRun(view({ sameInputRunTimes: times }), 'u1', free, NOW),
    ).toEqual({
      kind: 'refused',
      refusal: { code: 'repeated', retryAt: NOW + MINUTE },
    })
    expect(
      placeRun(
        view({ sameInputRunTimes: [NOW - 10 * MINUTE, ...times.slice(1)] }),
        'u1',
        free,
        NOW,
      ),
    ).toEqual({ kind: 'admitted', slot: 0 })
  })

  test('refuses every run for the rest of the month once the quota is used', () => {
    expect(
      placeRun(view({ monthLiteSeconds: 3 * 3600 - 1 }), 'u1', free, NOW),
    ).toEqual({ kind: 'admitted', slot: 0 })
    expect(
      placeRun(view({ monthLiteSeconds: 3 * 3600 }), 'u1', free, NOW),
    ).toEqual({
      kind: 'refused',
      refusal: {
        code: 'quota-exceeded',
        retryAt: Date.parse('2027-01-01T00:00:00.000Z'),
      },
    })
  })

  test('tells a caller that waited out the queue when to come back', () => {
    expect(busyRefusal(free, NOW)).toEqual({
      code: 'busy',
      retryAt: NOW + 30 * SECOND,
    })
  })
})

test('bills started seconds, four times over for a basic script', () => {
  expect(billedLiteSeconds('lite', 1500)).toBe(2)
  expect(billedLiteSeconds('basic', 1500)).toBe(8)
  expect(billedLiteSeconds('lite', 0)).toBe(0)
})

test('keys usage by UTC month', () => {
  expect(monthOf(Date.parse('2026-12-31T23:59:59.000Z'))).toBe('2026-12')
  expect(monthOf(Date.parse('2027-01-01T00:00:00.000Z'))).toBe('2027-01')
})

describe('classifying how a script ended', () => {
  const exit = (overrides: Partial<Parameters<typeof classifyScriptExit>[0]>) =>
    classifyScriptExit(
      {
        exitCode: 0,
        elapsedMs: 300,
        stderrTail: '',
        outputBytes: 0,
        outputFiles: 0,
        ...overrides,
      },
      free,
    )

  test.each([
    ['exit 0', 'completed', {}],
    ['a failing exit code', 'completed', { exitCode: 2, stderrTail: 'boom' }],
    ['timeout stopped it', 'timeout', { exitCode: 124, elapsedMs: 60_000 }],
    ['timeout had to kill it', 'timeout', { exitCode: 137, elapsedMs: 65_000 }],
    ['the kernel killed it', 'out-of-memory', { exitCode: 137 }],
    [
      'Node ran out of heap',
      'out-of-memory',
      {
        exitCode: 134,
        stderrTail:
          'FATAL ERROR: Reached heap limit\nJavaScript heap out of memory',
      },
    ],
    [
      'Python raised MemoryError',
      'out-of-memory',
      { exitCode: 1, stderrTail: 'Traceback\nMemoryError\n' },
    ],
    ['it hit the file size limit', 'output-too-large', { exitCode: 153 }],
    [
      'its files passed 10 MB',
      'output-too-large',
      { outputBytes: 10 * 1024 * 1024 + 1 },
    ],
    ['it wrote more than 100 files', 'output-too-large', { outputFiles: 101 }],
  ] as const)('%s → %s', (_name, status, overrides) => {
    expect(exit(overrides)).toBe(status)
  })
})
