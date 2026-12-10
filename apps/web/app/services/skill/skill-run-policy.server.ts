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
  'lite' | 'basic',
  {
    memoryMiB: number
    liteWeight: number
    nodeHeapMiB: number
    pythonMemoryMiB: number
  }
>

const SCRIPT_RUNTIMES = new Map<string, readonly string[]>([
  ['.py', ['python3']],
  ['.js', ['node']],
  ['.mjs', ['node']],
  ['.cjs', ['node']],
  ['.ts', ['node']],
  ['.sh', ['bash']],
])

export const SCRIPT_EXTENSIONS = new Intl.ListFormat('en', {
  type: 'disjunction',
}).format(SCRIPT_RUNTIMES.keys())

function extensionOf(path: string): string | null {
  const name = path.slice(path.lastIndexOf('/') + 1)
  const dot = name.lastIndexOf('.')
  return dot > 0 ? name.slice(dot).toLowerCase() : null
}

export function scriptRuntime(path: string): readonly string[] | null {
  const extension = extensionOf(path)
  return extension === null ? null : (SCRIPT_RUNTIMES.get(extension) ?? null)
}

export function isSkillScript(path: string): boolean {
  return path.startsWith('/scripts/') || scriptRuntime(path) !== null
}

export type ScriptSize = keyof typeof SCRIPT_SIZES

export function billedLiteSeconds(size: ScriptSize, heldMs: number) {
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

export type ScriptRunVerdict =
  | { status: 'completed' }
  | { status: 'timeout' | 'out-of-memory' | 'output-too-large' }
  | { status: 'needs-network'; hosts: string[] }
  | { status: 'needs-package'; name: string }
  | { status: 'needs-command'; name: string }
  | { status: 'missing-file'; path: string }

export type ScriptRunStatus = ScriptRunVerdict['status']

export const SCRIPT_RUN_STATUSES = [
  'completed',
  'timeout',
  'out-of-memory',
  'output-too-large',
  'needs-network',
  'needs-package',
  'needs-command',
  'missing-file',
] as const satisfies readonly ScriptRunStatus[]

const NEEDS_THE_USERS_MACHINE = new Set<ScriptRunStatus>([
  'needs-network',
  'needs-package',
  'needs-command',
])

export function needsTheUsersMachine(
  verdict: ScriptRunVerdict,
): verdict is Extract<
  ScriptRunVerdict,
  { status: 'needs-network' | 'needs-package' | 'needs-command' }
> {
  return NEEDS_THE_USERS_MACHINE.has(verdict.status)
}

export function verdictDetail(verdict: ScriptRunVerdict): string | null {
  const { status: _status, ...detail } = verdict
  return Object.keys(detail).length === 0 ? null : JSON.stringify(detail)
}

export function verdictFromRun(run: {
  status: ScriptRunStatus
  detail: string | null
}): ScriptRunVerdict {
  return {
    ...(run.detail === null ? {} : (JSON.parse(run.detail) as object)),
    status: run.status,
  } as ScriptRunVerdict
}

const SIGKILL_EXIT = 137
const SIGXFSZ_EXIT = 153
const TIMEOUT_EXIT = 124
const OUT_OF_MEMORY_MESSAGES = /JavaScript heap out of memory|\bMemoryError\b/u
const MISSING_PACKAGE_MESSAGES = [
  /ModuleNotFoundError: No module named '([^'.]+)/u,
  /Cannot find (?:package|module) '((?:@[^'/]+\/)?[^'./][^'/]*)/u,
] as const
const SHELL_MISSING_COMMAND = /: ([^\s:/]+): (?:command )?not found$/mu
const SPAWN_MISSING_COMMAND = /Error: spawn (\S+) ENOENT/u
const MISSING_FILE_MESSAGES = [
  /FileNotFoundError: \[Errno 2\] No such file or directory: '([^']+)'/gu,
  /ENOENT: no such file or directory, \w+ '([^']+)'/gu,
] as const

export type ScriptExit = {
  exitCode: number
  elapsedMs: number
  stderrTail: string
  outputBytes: number
  outputFiles: number
  network: readonly string[]
}

export function classifyScriptExit(
  exit: ScriptExit,
  limits: SkillRunLimits,
): ScriptRunVerdict {
  if (exit.network.length > 0)
    return { status: 'needs-network', hosts: [...exit.network] }
  if (exit.exitCode === TIMEOUT_EXIT || exit.elapsedMs >= limits.runTimeoutMs)
    return { status: 'timeout' }
  if (
    exit.exitCode === SIGXFSZ_EXIT ||
    exit.outputBytes > limits.outputMaxBytes ||
    exit.outputFiles > limits.outputMaxFiles
  )
    return { status: 'output-too-large' }
  if (
    exit.exitCode === SIGKILL_EXIT ||
    (exit.exitCode !== 0 && OUT_OF_MEMORY_MESSAGES.test(exit.stderrTail))
  )
    return { status: 'out-of-memory' }
  const shellMissing = SHELL_MISSING_COMMAND.exec(exit.stderrTail)?.[1]
  if (shellMissing) return { status: 'needs-command', name: shellMissing }
  if (exit.exitCode === 0) return { status: 'completed' }
  const missingPackage = firstMatch(MISSING_PACKAGE_MESSAGES, exit.stderrTail)
  if (missingPackage) return { status: 'needs-package', name: missingPackage }
  const spawnMissing = SPAWN_MISSING_COMMAND.exec(exit.stderrTail)?.[1]
  if (spawnMissing) return { status: 'needs-command', name: spawnMissing }
  const missingFile = MISSING_FILE_MESSAGES.flatMap((pattern) => [
    ...exit.stderrTail.matchAll(pattern),
  ]).at(-1)?.[1]
  if (missingFile) return { status: 'missing-file', path: missingFile }
  return { status: 'completed' }
}

function firstMatch(
  patterns: readonly RegExp[],
  text: string,
): string | undefined {
  for (const pattern of patterns) {
    const found = pattern.exec(text)?.[1]
    if (found) return found
  }
  return undefined
}

export type SkillRunRequest = {
  workspaceId: string
  userId: string
  tier: PlanTier
  versionId: string
  files: Array<{ path: string; r2Key: string; sha256: string }>
  script: { path: string }
  args: string[]
  inputs: Record<string, string>
  startSize?: ScriptSize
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
      status: 'ran'
      verdict: ScriptRunVerdict
      size: ScriptSize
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
