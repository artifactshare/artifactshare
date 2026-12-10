import { WorkerEntrypoint } from 'cloudflare:workers'
import { z } from 'zod'
import { isProduction } from '../app/lib/hosts'
import { sweepExpiredSkillRunOutputs } from '../app/services/skill/skill-run-outputs.server'
import {
  scriptRuntime,
  skillRunInputKey,
  skillRunLimits,
  type ScriptSize,
  type SkillRunLimits,
  type SkillRunnerBinding,
  type SkillRunRequest,
  type SkillRunResult,
} from '../app/services/skill/skill-run-policy.server'
import type { SkillRunGate } from './skill-run-gate'
import type {
  ScriptExecution,
  ScriptJob,
  SkillScriptContainer,
} from './skill-script-container'

export { SkillRunGate } from './skill-run-gate'
export { SkillScriptContainer } from './skill-script-container'

export type SkillRunnerEnv = {
  APP_ENV: string
  BUCKET: R2Bucket
  SKILL_RUN_GATE: DurableObjectNamespace<SkillRunGate>
  SKILL_SCRIPT_CONTAINER: DurableObjectNamespace<SkillScriptContainer>
  SKILL_RUN_LIMITS?: string
}

const SIZES_TO_TRY = ['lite', 'basic'] as const satisfies ScriptSize[]

const LimitsOverrideSchema = z
  .object({
    workspaceConcurrency: z.number().int().positive(),
    userConcurrency: z.number().int().positive(),
    callsPerMinute: z.number().int().positive(),
    sameInputRuns: z.number().int().positive(),
    sameInputWindowMs: z.number().int().positive(),
    monthlyLiteSeconds: z.number().int().nonnegative(),
    queueWaitMs: z.number().int().nonnegative(),
    runTimeoutMs: z.number().int().positive(),
    outputMaxBytes: z.number().int().positive(),
    outputMaxFiles: z.number().int().positive(),
  } satisfies Record<keyof SkillRunLimits, z.ZodType>)
  .partial()

export default class SkillRunner
  extends WorkerEntrypoint<SkillRunnerEnv>
  implements SkillRunnerBinding
{
  async run(request: SkillRunRequest): Promise<SkillRunResult> {
    const arrivedAt = Date.now()
    const runtime = scriptRuntime(request.script.path)
    if (!runtime) throw new Error(`No runtime runs ${request.script.path}.`)
    const runId = crypto.randomUUID()
    const limits = skillRunLimits(request.tier, limitsOverride(this.env))
    const gate = this.env.SKILL_RUN_GATE.getByName(request.workspaceId)
    const admission = await gate.admit({
      runId,
      userId: request.userId,
      inputKey: await skillRunInputKey(request),
      limits,
    })
    if (admission.kind === 'refused')
      return { status: 'refused', runId, refusal: admission.refusal }

    const container = this.env.SKILL_SCRIPT_CONTAINER.getByName(
      `${request.workspaceId}:${admission.slot}`,
    )
    const held: Array<{ size: ScriptSize; ms: number }> = []
    let execution: ScriptExecution | undefined
    let billedLiteSeconds: number
    try {
      for (const size of SIZES_TO_TRY.slice(
        SIZES_TO_TRY.indexOf(request.startSize ?? 'lite'),
      )) {
        execution = await this.#attempt(container, held, {
          runId,
          request,
          limits,
          runtime,
          size,
        })
        if (execution.verdict.status !== 'out-of-memory') break
      }
    } finally {
      billedLiteSeconds = await gate.release({
        slot: admission.slot,
        runId,
        held,
      })
    }
    const { setupMs, runMs, coldStart, ...result } = execution!
    return {
      ...result,
      status: 'ran',
      size: held.at(-1)!.size,
      runId,
      timing: {
        queuedMs: admission.queuedMs,
        setupMs,
        runMs,
        totalMs: Date.now() - arrivedAt,
        coldStart,
      },
      billedLiteSeconds,
    }
  }

  async #attempt(
    container: DurableObjectStub<SkillScriptContainer>,
    held: Array<{ size: ScriptSize; ms: number }>,
    job: ScriptJob,
  ): Promise<ScriptExecution> {
    const startedAt = Date.now()
    try {
      return await container.execute(job)
    } finally {
      held.push({ size: job.size, ms: Date.now() - startedAt })
    }
  }

  async scheduled() {
    await sweepExpiredSkillRunOutputs(this.env.BUCKET, Date.now())
  }
}

function limitsOverride(env: SkillRunnerEnv): Partial<SkillRunLimits> {
  if (isProduction(env) || !env.SKILL_RUN_LIMITS) return {}
  return LimitsOverrideSchema.parse(JSON.parse(env.SKILL_RUN_LIMITS))
}
