import { env } from 'cloudflare:workers'
import type { Kysely } from 'kysely'
import { nanoid } from 'nanoid'
import type { BillingPlan } from '~/lib/billing-prices'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { planTier } from '~/lib/plan-tier'
import { computeTextSha256Hex } from '~/lib/sha256'
import type { DB, SkillRunStatus } from '~/types/db'
import { openSkillScript, type SkillReader } from './skill-read.server'
import {
  needsTheUsersMachine,
  SCRIPT_RUN_STATUSES,
  scriptRuntime,
  verdictDetail,
  verdictFromRun,
  type ScriptRunVerdict,
  type ScriptSize,
  type SkillRunRefusalCode,
  type SkillRunResult,
  type SkillRunnerBinding,
} from './skill-run-policy.server'

export type SkillRunRefusedCode =
  | 'unsupported-runtime'
  | 'skill-not-approved'
  | 'runner-unavailable'
  | SkillRunRefusalCode

type RunTarget = {
  skillId: string
  versionNumber: number
  scriptPath: string
}

export type RunSkillScriptOutcome =
  | { kind: 'not-found' }
  | { kind: 'file-not-found' }
  | { kind: 'not-a-script' }
  | {
      kind: 'refused'
      target: RunTarget
      code: SkillRunRefusedCode
      retryAt: number | null
    }
  | {
      kind: 'ran'
      target: RunTarget
      result: Extract<SkillRunResult, { status: 'ran' }>
    }
  | {
      kind: 'remembered'
      target: RunTarget
      verdict: Extract<
        ScriptRunVerdict,
        { status: 'needs-network' | 'needs-package' | 'needs-command' }
      >
    }

export async function runSkillScript(
  db: Kysely<DB>,
  reader: SkillReader,
  plan: BillingPlan,
  request: {
    skillId: string
    script: string
    version: number | null
    args: string[]
    inputs: Record<string, string>
  },
): Promise<RunSkillScriptOutcome> {
  const startedAt = Date.now()
  const opened = await openSkillScript(
    db,
    reader,
    request.skillId,
    request.script,
    request.version,
  )
  if (opened.kind !== 'ok') return opened
  const { skill, file } = opened
  const target: RunTarget = {
    skillId: skill.id,
    versionNumber: skill.version.number,
    scriptPath: file.path,
  }
  const argsSha256 = await computeTextSha256Hex(JSON.stringify(request.args))
  const record = (
    status: SkillRunStatus,
    run: {
      id: string
      exitCode: number | null
      billed: number
      size?: ScriptSize
      detail?: string | null
    },
  ) =>
    db
      .insertInto('skill_runs')
      .values({
        id: run.id,
        workspace_id: reader.user.workspaceId,
        user_id: reader.user.id,
        skill_shareable_id: skill.id,
        version_id: skill.version.id,
        script_path: file.path,
        status,
        exit_code: run.exitCode,
        wall_ms: Date.now() - startedAt,
        billed_lite_seconds: run.billed,
        started_at: new Date(startedAt).toISOString(),
        size: run.size ?? null,
        args_sha256: argsSha256,
        detail: run.detail ?? null,
      })
      .execute()
      .catch((error: unknown) =>
        logErrorDiagnostic('skill_run_record_failed', error, {
          skill_shareable_id: skill.id,
        }),
      )
  const refuse = async (code: SkillRunRefusedCode, retryAt: number | null) => {
    await record(code, { id: nanoid(), exitCode: null, billed: 0 })
    return { kind: 'refused', target, code, retryAt } as const
  }

  if (!skill.scriptsApproved) return await refuse('skill-not-approved', null)
  if (!scriptRuntime(file.path))
    return await refuse('unsupported-runtime', null)

  const earlier = await earlierRuns(db, skill.version.id, file.path)
  const lastWithTheseArgs = earlier.find(
    (run) => run.args_sha256 === argsSha256,
  )
  const remembered = lastWithTheseArgs && verdictFromRun(lastWithTheseArgs)
  if (remembered && needsTheUsersMachine(remembered)) {
    await record(remembered.status, {
      id: nanoid(),
      exitCode: null,
      billed: 0,
      detail: lastWithTheseArgs.detail,
    })
    return { kind: 'remembered', target, verdict: remembered }
  }

  const runner = env.SKILL_RUNNER as unknown as SkillRunnerBinding | undefined
  if (!runner) return await refuse('runner-unavailable', null)
  let result: SkillRunResult
  try {
    result = await runner.run({
      workspaceId: reader.user.workspaceId,
      userId: reader.user.id,
      tier: planTier(plan),
      versionId: skill.version.id,
      files: skill.files.map(({ path, r2Key, sha256 }) => ({
        path,
        r2Key,
        sha256,
      })),
      script: { path: file.path },
      args: request.args,
      inputs: request.inputs,
      startSize: earlier.some((run) => run.size === 'basic') ? 'basic' : 'lite',
    })
  } catch (error) {
    logErrorDiagnostic('skill_run_failed', error, {
      skill_shareable_id: skill.id,
    })
    return await refuse('runner-unavailable', null)
  }
  if (result.status === 'refused') {
    await record(result.refusal.code, {
      id: result.runId,
      exitCode: null,
      billed: 0,
    })
    return {
      kind: 'refused',
      target,
      code: result.refusal.code,
      retryAt: result.refusal.retryAt,
    }
  }
  await record(result.verdict.status, {
    id: result.runId,
    exitCode: result.exitCode,
    billed: result.billedLiteSeconds,
    size: result.size,
    detail: verdictDetail(result.verdict),
  })
  return { kind: 'ran', target, result }
}

const REMEMBERED_RUNS = 20

async function earlierRuns(
  db: Kysely<DB>,
  versionId: string,
  scriptPath: string,
) {
  return await db
    .selectFrom('skill_runs')
    .select(['status', 'detail', 'size', 'args_sha256'])
    .where('version_id', '=', versionId)
    .where('script_path', '=', scriptPath)
    .where('status', 'in', SCRIPT_RUN_STATUSES)
    .orderBy('started_at', 'desc')
    .limit(REMEMBERED_RUNS)
    .execute()
    .then((runs) =>
      runs.map((run) => ({
        ...run,
        status: run.status as (typeof SCRIPT_RUN_STATUSES)[number],
      })),
    )
}
