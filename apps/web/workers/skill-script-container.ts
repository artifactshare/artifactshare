import type { SkillScriptSize } from '@artifactshare/contract'
import { DurableObject } from 'cloudflare:workers'
import { computeFileSha256 } from '../app/lib/sha256'
import { putSkillRunOutput } from '../app/services/skill/skill-run-outputs.server'
import {
  SCRIPT_SIZES,
  classifyScriptExit,
  type ScriptRunStatus,
  type SkillRunLimits,
  type SkillRunOutput,
  type SkillRunRequest,
} from '../app/services/skill/skill-run-policy.server'
import type { SkillRunnerEnv } from './skill-runner'

const MINUTE_MS = 60_000
const IDLE_MS = 2 * MINUTE_MS
const MAX_AWAKE_MS = 30 * MINUTE_MS
const STDOUT_CAP_BYTES = 32 * 1024
const STDERR_CAP_BYTES = 16 * 1024
const INLINE_TEXT_MAX_BYTES = 16 * 1024
const MAX_PROCESSES = 64
const KILL_GRACE_SECONDS = 5
const EXEC_MARGIN_MS = 30_000
const MIB = 1024 * 1024
const HELPERS = '/opt/skill-runner'
const RUNNER_USER = 'runner'
const RUNTIMES: Record<string, readonly string[]> = {
  '.py': ['python3'],
  '.js': ['node'],
  '.mjs': ['node'],
  '.cjs': ['node'],
  '.ts': ['node'],
  '.sh': ['bash'],
}

type ContainerState = { size: SkillScriptSize; startedAt: number }

type Collected = {
  stdout: Uint8Array
  stderr: Uint8Array
  stdoutTruncated: boolean
  stderrTruncated: boolean
  files: Array<{ name: string; bytes: Uint8Array }>
  largestBytes: number
  fileCount: number
}

export type ScriptJob = {
  runId: string
  request: SkillRunRequest
  limits: SkillRunLimits
}

export type ScriptExecution = {
  status: ScriptRunStatus
  exitCode: number
  stdout: string
  stderr: string
  stdoutTruncated: boolean
  stderrTruncated: boolean
  outputs: SkillRunOutput[]
  setupMs: number
  runMs: number
  coldStart: boolean
}

export class SkillScriptContainer extends DurableObject<SkillRunnerEnv> {
  #busy = false

  async execute(job: ScriptJob): Promise<ScriptExecution> {
    this.#busy = true
    await this.ctx.storage.deleteAlarm()
    try {
      return await this.#execute(job)
    } finally {
      this.#busy = false
      await this.ctx.storage.setAlarm(Date.now() + IDLE_MS)
    }
  }

  async #execute(job: ScriptJob): Promise<ScriptExecution> {
    const setupStarted = Date.now()
    const { container, coldStart } = await this.#awake(job.request.script.size)
    const runDir = `/work/${job.runId}`
    try {
      const skillDir = await this.#install(container, job.request)
      await this.#prepare(container, runDir, job.request.inputs)
      const runStarted = Date.now()
      const exitCode = await this.#runScript(container, runDir, skillDir, job)
      const runMs = Date.now() - runStarted
      const collected = await this.#collect(container, runDir, job.limits)
      const stderr = decode(collected.stderr)
      const status = classifyScriptExit(
        {
          exitCode,
          elapsedMs: runMs,
          stderrTail: stderr.slice(-2048),
          outputBytes: collected.largestBytes,
          outputFiles: collected.fileCount,
        },
        job.limits,
      )
      return {
        status,
        exitCode,
        stdout: decode(collected.stdout),
        stderr,
        stdoutTruncated: collected.stdoutTruncated,
        stderrTruncated: collected.stderrTruncated,
        outputs:
          status === 'completed' ? await this.#store(job, collected.files) : [],
        setupMs: runStarted - setupStarted,
        runMs,
        coldStart,
      }
    } catch (error) {
      await container.destroy().catch(() => undefined)
      throw error
    } finally {
      await this.#clean(container, runDir).catch(() => undefined)
    }
  }

  async alarm() {
    if (this.#busy) return
    const container = this.ctx.container
    if (container?.running) await container.destroy()
  }

  async #awake(
    size: SkillScriptSize,
  ): Promise<{ container: Container; coldStart: boolean }> {
    const container = this.ctx.container
    const image = container?.images.runner
    if (!container || !image)
      throw new Error('The skill runner container is not configured.')
    const now = Date.now()
    const state = this.ctx.storage.kv.get<ContainerState>('container')
    if (
      container.running &&
      state?.size === size &&
      now - state.startedAt < MAX_AWAKE_MS
    )
      return { container, coldStart: false }
    if (container.running) await container.destroy()
    container.start({ image, enableInternet: false, instance: size })
    this.ctx.storage.kv.put<ContainerState>('container', {
      size,
      startedAt: now,
    })
    return { container, coldStart: true }
  }

  async #install(
    container: Container,
    request: SkillRunRequest,
  ): Promise<string> {
    const skillDir = `/skills/${request.versionId}`
    const ready = await run(container, ['test', '-f', `${skillDir}/.ready`])
    if (ready.exitCode === 0) return skillDir
    const files = await Promise.all(
      request.files.map(async (file) => {
        const object = await this.env.BUCKET.get(file.r2Key)
        if (!object) throw new Error(`Skill file ${file.path} is missing.`)
        const bytes = await object.arrayBuffer()
        if ((await computeFileSha256(bytes)) !== file.sha256)
          throw new Error(`Skill file ${file.path} does not match its hash.`)
        return { path: file.path, bytes: new Uint8Array(bytes) }
      }),
    )
    await unpack(container, skillDir, files, ['--touch', '.ready'])
    return skillDir
  }

  async #prepare(
    container: Container,
    runDir: string,
    inputs: Record<string, string>,
  ) {
    const encoder = new TextEncoder()
    await unpack(
      container,
      runDir,
      Object.entries(inputs).map(([name, text]) => ({
        path: `files/${name}`,
        bytes: encoder.encode(text),
      })),
      [
        '--owner',
        RUNNER_USER,
        '--dir',
        'files',
        '--dir',
        'tmp',
        '--touch',
        '.started',
      ],
    )
  }

  async #runScript(
    container: Container,
    runDir: string,
    skillDir: string,
    job: ScriptJob,
  ): Promise<number> {
    const { script, args } = job.request
    const runtime = RUNTIMES[script.path.slice(script.path.lastIndexOf('.'))]
    if (!runtime) throw new Error(`No runtime runs ${script.path}.`)
    const size = SCRIPT_SIZES[script.size]
    const limits = [
      'prlimit',
      `--fsize=${job.limits.outputMaxBytes + 1}`,
      `--nproc=${MAX_PROCESSES}`,
      ...(runtime[0] === 'python3'
        ? [`--as=${size.pythonMemoryMiB * MIB}`]
        : []),
    ]
    const result = await run(
      container,
      [
        'sh',
        '-c',
        'out=$1 err=$2; shift 2; exec "$@" >"$out" 2>"$err"',
        'sh',
        `${runDir}/stdout`,
        `${runDir}/stderr`,
        ...limits,
        'timeout',
        '-k',
        String(KILL_GRACE_SECONDS),
        String(Math.ceil(job.limits.runTimeoutMs / 1000)),
        ...runtime,
        `${skillDir}${script.path}`,
        ...args,
      ],
      {
        cwd: `${runDir}/files`,
        user: RUNNER_USER,
        env: {
          PATH: '/usr/local/bin:/usr/bin:/bin',
          HOME: `${runDir}/files`,
          TMPDIR: `${runDir}/tmp`,
          LANG: 'C.UTF-8',
          PYTHONDONTWRITEBYTECODE: '1',
          PYTHONIOENCODING: 'utf-8',
          NODE_OPTIONS: `--max-old-space-size=${size.nodeHeapMiB}`,
          SKILL_DIR: skillDir,
        },
        signal: AbortSignal.timeout(
          job.limits.runTimeoutMs + KILL_GRACE_SECONDS * 1000 + EXEC_MARGIN_MS,
        ),
      },
    )
    return result.exitCode
  }

  async #collect(
    container: Container,
    runDir: string,
    limits: SkillRunLimits,
  ): Promise<Collected> {
    const result = await run(
      container,
      [
        'python3',
        `${HELPERS}/collect.py`,
        runDir,
        String(STDOUT_CAP_BYTES),
        String(STDERR_CAP_BYTES),
        String(limits.outputMaxBytes),
        String(limits.outputMaxFiles),
      ],
      { user: RUNNER_USER },
    )
    if (result.exitCode !== 0)
      throw new Error(`Collecting the run failed: ${decode(result.stderr)}`)
    const raw = new Uint8Array(result.stdout)
    const newline = raw.indexOf(10)
    const header = JSON.parse(decode(raw.subarray(0, newline))) as {
      stdout_size: number
      stdout_bytes: number
      stderr_size: number
      stderr_bytes: number
      files: Array<{ name: string; size: number }>
      count: number
      total: number
      too_large: boolean
    }
    let offset = newline + 1
    const take = (length: number) => {
      const chunk = raw.subarray(offset, offset + length)
      offset += length
      return chunk
    }
    const stdout = take(header.stdout_bytes)
    const stderr = take(header.stderr_bytes)
    return {
      stdout,
      stderr,
      stdoutTruncated: header.stdout_size > header.stdout_bytes,
      stderrTruncated: header.stderr_size > header.stderr_bytes,
      files: header.too_large
        ? []
        : header.files.map((file) => ({
            name: file.name,
            bytes: take(file.size),
          })),
      largestBytes: Math.max(
        header.total,
        header.stdout_size,
        header.stderr_size,
      ),
      fileCount: header.count,
    }
  }

  async #store(
    job: ScriptJob,
    files: Collected['files'],
  ): Promise<SkillRunOutput[]> {
    const now = Date.now()
    let inlineBudget = 4 * INLINE_TEXT_MAX_BYTES
    const texts = files.map(({ bytes }) => {
      const text =
        bytes.byteLength <= Math.min(INLINE_TEXT_MAX_BYTES, inlineBudget)
          ? strictText(bytes)
          : null
      if (text !== null) inlineBudget -= bytes.byteLength
      return text
    })
    return await Promise.all(
      files.map(async (file, index) => ({
        name: file.name,
        size: file.bytes.byteLength,
        ref: await putSkillRunOutput(this.env.BUCKET, {
          runId: job.runId,
          index,
          userId: job.request.userId,
          name: file.name,
          bytes: file.bytes,
          now,
        }),
        text: texts[index] ?? null,
      })),
    )
  }

  async #clean(container: Container, runDir: string) {
    await run(container, [
      'sh',
      '-c',
      'pkill -KILL -u "$1"; rm -rf "$2"; find /tmp /var/tmp /dev/shm -user "$1" -delete 2>/dev/null; true',
      'sh',
      RUNNER_USER,
      runDir,
    ])
  }
}

async function run(
  container: Container,
  command: string[],
  options: ContainerExecOptions = {},
): Promise<ExecOutput> {
  const process = await container.exec(command, options)
  return await process.output()
}

async function unpack(
  container: Container,
  root: string,
  files: Array<{ path: string; bytes: Uint8Array }>,
  flags: string[],
) {
  const encoder = new TextEncoder()
  const frames = files.flatMap((file) => [
    encoder.encode(
      `${JSON.stringify({ path: file.path, size: file.bytes.byteLength })}\n`,
    ),
    file.bytes,
  ])
  const result = await run(
    container,
    ['python3', `${HELPERS}/unpack.py`, root, ...flags],
    { stdin: new Blob(frames as BlobPart[]).stream() },
  )
  if (result.exitCode !== 0)
    throw new Error(
      `Writing files into ${root} failed: ${decode(result.stderr)}`,
    )
}

function decode(bytes: Uint8Array | ArrayBuffer): string {
  return new TextDecoder().decode(bytes)
}

function strictText(bytes: Uint8Array): string | null {
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return null
  }
}
