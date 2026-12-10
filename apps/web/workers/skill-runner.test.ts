import { expect, test, vi } from 'vitest'
import type { ScriptRunVerdict } from '../app/services/skill/skill-run-policy.server'
import type { SkillRunnerEnv } from './skill-runner'
import type { ScriptExecution, ScriptJob } from './skill-script-container'

vi.mock('cloudflare:workers', () => ({
  DurableObject: class {},
  WorkerEntrypoint: class {
    env: unknown

    constructor(_ctx: unknown, env: unknown) {
      this.env = env
    }
  },
}))

const { default: SkillRunner } = await import('./skill-runner')

function runnerWhoseScriptEnds(verdicts: Record<ScriptJob['size'], string>) {
  const jobs: ScriptJob[] = []
  const releases: unknown[] = []
  const execution = (verdict: ScriptRunVerdict): ScriptExecution => ({
    verdict,
    exitCode: verdict.status === 'completed' ? 0 : 137,
    stdout: '',
    stderr: '',
    stdoutTruncated: false,
    stderrTruncated: false,
    outputs: [],
    setupMs: 1,
    runMs: 1,
    coldStart: false,
  })
  const env = {
    APP_ENV: 'development',
    SKILL_RUN_GATE: {
      getByName: () => ({
        admit: async () => ({ kind: 'admitted', slot: 0, queuedMs: 0 }),
        release: async (lease: unknown) => {
          releases.push(lease)
          return 0
        },
      }),
    },
    SKILL_SCRIPT_CONTAINER: {
      getByName: () => ({
        execute: async (job: ScriptJob) => {
          jobs.push(job)
          return execution({
            status: verdicts[job.size],
          } as ScriptRunVerdict)
        },
      }),
    },
  } as unknown as SkillRunnerEnv
  const runner = new SkillRunner({} as ExecutionContext, env)
  const run = (startSize?: ScriptJob['size']) =>
    runner.run({
      ...(startSize ? { startSize } : {}),
      workspaceId: 'ws1',
      userId: 'u1',
      tier: 'free',
      versionId: 'v1',
      files: [],
      script: { path: '/scripts/build.mjs' },
      args: [],
      inputs: {},
    })
  return { run, jobs, releases }
}

test('a script that runs out of memory at the small size runs once more at the large size, in the same slot', async () => {
  const { run, jobs, releases } = runnerWhoseScriptEnds({
    lite: 'out-of-memory',
    basic: 'completed',
  })

  const result = await run()

  expect(result).toMatchObject({
    status: 'ran',
    size: 'basic',
    verdict: { status: 'completed' },
  })
  expect(jobs.map((job) => job.size)).toEqual(['lite', 'basic'])
  expect(releases).toEqual([
    {
      slot: 0,
      runId: expect.any(String),
      held: [
        { size: 'lite', ms: expect.any(Number) },
        { size: 'basic', ms: expect.any(Number) },
      ],
    },
  ])
})

test('a script that fits the small size runs once', async () => {
  const { run, jobs } = runnerWhoseScriptEnds({
    lite: 'completed',
    basic: 'completed',
  })

  await expect(run()).resolves.toMatchObject({ size: 'lite' })
  expect(jobs.map((job) => job.size)).toEqual(['lite'])
})

test('a script that runs out of memory at the large size too ends there', async () => {
  const { run, jobs } = runnerWhoseScriptEnds({
    lite: 'out-of-memory',
    basic: 'out-of-memory',
  })

  await expect(run()).resolves.toMatchObject({
    size: 'basic',
    verdict: { status: 'out-of-memory' },
  })
  expect(jobs.map((job) => job.size)).toEqual(['lite', 'basic'])
})

test('a script known to need the large size starts there and runs once', async () => {
  const { run, jobs } = runnerWhoseScriptEnds({
    lite: 'out-of-memory',
    basic: 'completed',
  })

  const result = await run('basic')

  expect(result).toMatchObject({ status: 'ran', size: 'basic' })
  expect(jobs.map((job) => job.size)).toEqual(['basic'])
})
