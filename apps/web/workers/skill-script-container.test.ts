import { expect, test, vi } from 'vitest'
import { skillRunLimits } from '../app/services/skill/skill-run-policy.server'
import type { SkillRunnerEnv } from './skill-runner'
import type { ScriptJob } from './skill-script-container'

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

const { SkillScriptContainer } = await import('./skill-script-container')

const EMPTY_RUN = `${JSON.stringify({
  stdout_size: 0,
  stdout_bytes: 0,
  stderr_size: 0,
  stderr_bytes: 0,
  files: [],
  count: 0,
  total: 0,
  too_large: false,
  network: [],
})}\n`

function containerWithFiles(options: { cleanFails?: number[] } = {}) {
  let running = false
  let cleans = 0
  const left = new Set<string>()
  const seenAtStart: string[][] = []
  const output = (exitCode: number, stdout = '') => ({
    output: async () => ({
      exitCode,
      stdout: new TextEncoder().encode(stdout).buffer,
      stderr: new ArrayBuffer(0),
    }),
  })
  const container = {
    get running() {
      return running
    },
    images: { runner: 'runner-image' },
    start() {
      running = true
    },
    async destroy() {
      running = false
      left.clear()
    },
    async exec(command: string[]) {
      const line = command.join(' ')
      if (line.includes('clean.sh')) {
        cleans += 1
        if (options.cleanFails?.includes(cleans)) return output(1)
        left.clear()
        return output(0)
      }
      if (line.includes('collect.py')) return output(0, EMPTY_RUN)
      if (line.includes(' timeout ')) {
        seenAtStart.push([...left])
        left.add(`/run/lock/marker-${seenAtStart.length}`)
      }
      return output(0)
    },
  }
  const storage = new Map<string, unknown>()
  const ctx = {
    container,
    storage: {
      deleteAlarm: async () => undefined,
      setAlarm: async () => undefined,
      kv: {
        get: (key: string) => storage.get(key),
        put: (key: string, value: unknown) => storage.set(key, value),
      },
    },
  }
  const object = new SkillScriptContainer(
    ctx as unknown as DurableObjectState,
    {} as SkillRunnerEnv,
  )
  return { object, seenAtStart, isRunning: () => running }
}

function job(userId: string, runId: string): ScriptJob {
  return {
    runId,
    limits: skillRunLimits('team'),
    runtime: ['python3'],
    size: 'lite',
    request: {
      workspaceId: 'ws1',
      userId,
      tier: 'team',
      versionId: 'v1',
      files: [],
      script: { path: '/scripts/report.py' },
      args: [],
      inputs: {},
    },
  }
}

test("a script never starts while files of the workspace's previous run remain, even when cleaning after that run failed", async () => {
  const { object, seenAtStart } = containerWithFiles({ cleanFails: [2] })

  await object.execute(job('member', 'run-1'))
  await object.execute(job('owner', 'run-2'))
  await object.execute(job('owner', 'run-3'))

  expect(seenAtStart).toEqual([[], [], []])
})

test('a run whose container cannot be cleaned first fails without starting the script', async () => {
  const { object, seenAtStart, isRunning } = containerWithFiles({
    cleanFails: [1],
  })

  await expect(object.execute(job('member', 'run-1'))).rejects.toThrow(
    /Cleaning the container failed/,
  )

  expect(seenAtStart).toEqual([])
  expect(isRunning()).toBe(false)
})
