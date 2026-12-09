import type { SkillScriptSize } from '@artifactshare/contract'
import type { PlanTier } from '~/lib/plan-tier'
import { computeTextSha256 } from '~/lib/sha256'

const SECOND_MS = 1000
const MINUTE_MS = 60 * SECOND_MS
const HOUR_SECONDS = 60 * 60
const MIB = 1024 * 1024

export type SkillRunLimits = {
  workspaceConcurrency: number
  userConcurrency: number
  callsPerMinute: number
  sameInputRuns: number
  sameInputWindowMs: number
  monthlyLiteSeconds: number
  queueWaitMs: number
  runTimeoutMs: number
  outputMaxBytes: number
  outputMaxFiles: number
}

const PLAN_LIMITS = {
  free: { workspaceConcurrency: 2, monthlyLiteSeconds: 3 * HOUR_SECONDS },
  individual: {
    workspaceConcurrency: 5,
    monthlyLiteSeconds: 30 * HOUR_SECONDS,
  },
  team: { workspaceConcurrency: 20, monthlyLiteSeconds: 300 * HOUR_SECONDS },
} as const satisfies Record<
  PlanTier,
  Pick<SkillRunLimits, 'workspaceConcurrency' | 'monthlyLiteSeconds'>
>

const SHARED_LIMITS = {
  userConcurrency: 2,
  callsPerMinute: 20,
  sameInputRuns: 5,
  sameInputWindowMs: 10 * MINUTE_MS,
  queueWaitMs: 30 * SECOND_MS,
  runTimeoutMs: 60 * SECOND_MS,
  outputMaxBytes: 10 * MIB,
  outputMaxFiles: 100,
} as const satisfies Omit<SkillRunLimits, keyof (typeof PLAN_LIMITS)['free']>

export function skillRunLimits(
  tier: PlanTier,
  override: Partial<SkillRunLimits> = {},
): SkillRunLimits {
  return { ...SHARED_LIMITS, ...PLAN_LIMITS[tier], ...override }
}

export const SCRIPT_SIZES = {
  lite: {
    memoryMiB: 256,
    liteWeight: 1,
    nodeHeapMiB: 160,
    pythonMemoryMiB: 224,
  },
  basic: {
    memoryMiB: 1024,
    liteWeight: 4,
    nodeHeapMiB: 768,
    pythonMemoryMiB: 960,
  },
} as const satisfies Record<
  SkillScriptSize,
  {
    memoryMiB: number
    liteWeight: number
    nodeHeapMiB: number
    pythonMemoryMiB: number
  }
>

const PURE_SCRIPT_RUNTIMES = new Map<string, readonly string[]>([
  ['.py', ['python3']],
  ['.js', ['node']],
  ['.mjs', ['node']],
  ['.cjs', ['node']],
  ['.ts', ['node']],
  ['.sh', ['bash']],
])

export const PURE_SCRIPT_EXTENSIONS = new Intl.ListFormat('en', {
  type: 'disjunction',
}).format(PURE_SCRIPT_RUNTIMES.keys())

export function pureScriptRuntime(path: string): readonly string[] | null {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? (PURE_SCRIPT_RUNTIMES.get(name.slice(dot)) ?? null) : null
}

export function billedLiteSeconds(size: SkillScriptSize, heldMs: number) {
  return Math.ceil(heldMs / SECOND_MS) * SCRIPT_SIZES[size].liteWeight
}

export type SkillRunRefusalCode =
  | 'rate-limited'
  | 'quota-exceeded'
  | 'repeated'
  | 'busy'

export type SkillRunRefusal = { code: SkillRunRefusalCode; retryAt: number }

type GateLease = { slot: number; userId: string }

export type GateView = {
  sameInputRunTimes: readonly number[]
  leases: readonly GateLease[]
  monthLiteSeconds: number
}

export type GatePlacement =
  | { kind: 'admitted'; slot: number }
  | { kind: 'wait' }
  | { kind: 'refused'; refusal: SkillRunRefusal }

export function screenCall(
  userCallTimes: readonly number[],
  limits: SkillRunLimits,
  now: number,
): SkillRunRefusal | null {
  const recent = userCallTimes.filter((at) => at > now - MINUTE_MS)
  if (recent.length < limits.callsPerMinute) return null
  const oldestCounted = recent.toSorted((a, b) => a - b)[
    recent.length - limits.callsPerMinute
  ]!
  return { code: 'rate-limited', retryAt: oldestCounted + MINUTE_MS }
}

export function placeRun(
  view: GateView,
  userId: string,
  limits: SkillRunLimits,
  now: number,
): GatePlacement {
  if (view.monthLiteSeconds >= limits.monthlyLiteSeconds)
    return refused('quota-exceeded', nextMonthStart(now))
  const sameInput = view.sameInputRunTimes
    .filter((at) => at > now - limits.sameInputWindowMs)
    .toSorted((a, b) => a - b)
  if (sameInput.length >= limits.sameInputRuns)
    return refused(
      'repeated',
      sameInput[sameInput.length - limits.sameInputRuns]! +
        limits.sameInputWindowMs,
    )
  const userHeld = view.leases.filter((lease) => lease.userId === userId)
  if (userHeld.length >= limits.userConcurrency) return { kind: 'wait' }
  const taken = new Set(view.leases.map((lease) => lease.slot))
  for (let slot = 0; slot < limits.workspaceConcurrency; slot += 1)
    if (!taken.has(slot)) return { kind: 'admitted', slot }
  return { kind: 'wait' }
}

export function busyRefusal(
  limits: SkillRunLimits,
  now: number,
): SkillRunRefusal {
  return { code: 'busy', retryAt: now + limits.queueWaitMs }
}

function refused(code: SkillRunRefusalCode, retryAt: number): GatePlacement {
  return { kind: 'refused', refusal: { code, retryAt } }
}

export function monthOf(now: number): string {
  return new Date(now).toISOString().slice(0, 7)
}

function nextMonthStart(now: number): number {
  const date = new Date(now)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1)
}

export type ScriptRunStatus =
  | 'completed'
  | 'timeout'
  | 'out-of-memory'
  | 'output-too-large'

const SIGKILL_EXIT = 137
const SIGXFSZ_EXIT = 153
const TIMEOUT_EXIT = 124
const OUT_OF_MEMORY_MESSAGES = /JavaScript heap out of memory|\bMemoryError\b/u

export function classifyScriptExit(
  exit: {
    exitCode: number
    elapsedMs: number
    stderrTail: string
    outputBytes: number
    outputFiles: number
  },
  limits: SkillRunLimits,
): ScriptRunStatus {
  if (exit.exitCode === TIMEOUT_EXIT || exit.elapsedMs >= limits.runTimeoutMs)
    return 'timeout'
  if (
    exit.exitCode === SIGXFSZ_EXIT ||
    exit.outputBytes > limits.outputMaxBytes ||
    exit.outputFiles > limits.outputMaxFiles
  )
    return 'output-too-large'
  if (
    exit.exitCode === SIGKILL_EXIT ||
    (exit.exitCode !== 0 && OUT_OF_MEMORY_MESSAGES.test(exit.stderrTail))
  )
    return 'out-of-memory'
  return 'completed'
}

export type SkillRunRequest = {
  workspaceId: string
  userId: string
  tier: PlanTier
  versionId: string
  files: Array<{ path: string; r2Key: string; sha256: string }>
  script: { path: string; size: SkillScriptSize }
  args: string[]
  inputs: Record<string, string>
}

export function skillRunInputKey(request: SkillRunRequest): Promise<string> {
  return computeTextSha256(
    JSON.stringify([
      request.versionId,
      request.script.path,
      request.args,
      Object.entries(request.inputs).toSorted(([a], [b]) =>
        a < b ? -1 : a > b ? 1 : 0,
      ),
    ]),
  )
}

export type SkillRunOutput = {
  name: string
  size: number
  ref: string
  text: string | null
}

type SkillRunTiming = {
  queuedMs: number
  setupMs: number
  runMs: number
  totalMs: number
  coldStart: boolean
}

export type SkillRunResult =
  | {
      status: ScriptRunStatus
      runId: string
      exitCode: number
      stdout: string
      stderr: string
      stdoutTruncated: boolean
      stderrTruncated: boolean
      outputs: SkillRunOutput[]
      timing: SkillRunTiming
      billedLiteSeconds: number
    }
  | { status: 'refused'; runId: string; refusal: SkillRunRefusal }

export type SkillRunnerBinding = {
  run(request: SkillRunRequest): Promise<SkillRunResult>
}
