import { createHash } from 'node:crypto'
import {
  WorkflowEntrypoint,
  type WorkflowEvent,
  type WorkflowStep,
} from 'cloudflare:workers'
import { z } from 'zod'
import { createDb } from '../app/services/db.server'
import {
  copyFiles,
  expireFileBackups,
  FILE_COPY_BATCH,
  type FileSlice,
  listFilesToCopy,
  sliceFilesToCopy,
  trackPaidFiles,
} from '../app/services/file-backup.server'
import { notifyWorkflowFailure } from './workflow-failure-alert'

const paramsSchema = z.strictObject({
  mode: z.enum(['backup', 'restore']).default('backup'),
  slice: z
    .strictObject({ after: z.string(), through: z.string().optional() })
    .optional(),
})

export type FileBackupParams = z.input<typeof paramsSchema>

const INSTANCES_PER_CREATE = 100

const retried = {
  retries: { limit: 5, delay: '10 seconds', backoff: 'exponential' },
  timeout: '5 minutes',
} as const
const copyConfig = {
  retries: { limit: 2, delay: '10 seconds', backoff: 'exponential' },
  timeout: '15 minutes',
} as const

const RETRY_DELAYS = ['1 minute', '10 minutes', '30 minutes'] as const

export interface FileBackupSummary {
  mode: 'backup' | 'restore'
  copied: number
  skipped: number
  failed: number
  expired: number
  instances_started: number
}

class FileBackupIncompleteError extends Error {
  override name = 'FileBackupIncompleteError'
}

export class FileBackupWorkflow extends WorkflowEntrypoint<
  Cloudflare.Env,
  FileBackupParams
> {
  async run(
    event: Readonly<WorkflowEvent<FileBackupParams>>,
    step: WorkflowStep,
  ): Promise<FileBackupSummary> {
    try {
      return await runFileBackup(event, step, this.env)
    } catch (error) {
      await step.do('notify file backup failure', async () => {
        await notifyWorkflowFailure(this.env.SLACK_ALERT_WEBHOOK_URL, {
          title: 'ファイルのバックアップに失敗しました',
          summary:
            '時間をおいてやり直しましたが、終わらなかった処理があります。',
          next: `Cloudflare のログで file_backup を検索し、実行 ID ${event.instanceId} のエラーを調べてください。`,
          event,
          error,
        })
      })
      throw error
    }
  }
}

async function runFileBackup(
  event: Readonly<WorkflowEvent<FileBackupParams>>,
  step: WorkflowStep,
  env: Cloudflare.Env,
): Promise<FileBackupSummary> {
  const { mode, slice: assigned } = paramsSchema.parse(
    event.schedule ? {} : (event.payload ?? {}),
  )
  const now = new Date(event.schedule?.scheduledTime ?? event.timestamp)
  const stores = {
    db: createDb(env.DB),
    bucket: env.BUCKET,
    backupBucket: env.BACKUP_BUCKET,
  }
  const summary: FileBackupSummary = {
    mode,
    copied: 0,
    skipped: 0,
    failed: 0,
    expired: 0,
    instances_started: 0,
  }
  let stepFailed = false
  const logStepFailure = (error: unknown) => {
    console.error('file_backup_step_failed', {
      instance: event.instanceId,
      error: error instanceof Error ? error.message : String(error),
    })
  }
  const continueAfterFailure = (error: unknown) => {
    stepFailed = true
    logStepFailure(error)
  }

  if (mode === 'backup' && assigned === undefined) {
    await step.do('track paid files', retried, () =>
      trackPaidFiles(stores.db, now),
    )
    try {
      for (let batch = 1, done = false; !done; batch += 1) {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each step expires the rows the step before left.
        const result = await step.do(`expire copies ${batch}`, retried, () =>
          expireFileBackups(stores, now),
        )
        summary.expired += result.expired
        done = result.done
      }
    } catch (error) {
      continueAfterFailure(error)
    }
  }

  let slice = assigned
  if (!slice) {
    const [first, ...others] = await step.do('slice files', retried, () =>
      sliceFilesToCopy(stores.db, mode),
    )
    slice = first ?? { after: '' }
    try {
      for (
        let start = 0;
        start < others.length;
        start += INSTANCES_PER_CREATE
      ) {
        const slices = others.slice(start, start + INSTANCES_PER_CREATE)
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- workflow steps run in a fixed order.
        summary.instances_started += await step.do(
          `start instances from ${start + 1}`,
          retried,
          () =>
            startInstances(
              env.FILE_BACKUP_WORKFLOW,
              event.instanceId,
              slices.map((other) => ({ mode, slice: other })),
            ),
        )
      }
    } catch (error) {
      continueAfterFailure(error)
    }
  }

  let failedKeys: string[] = []
  const copyBatch = async (name: string, keys: string[]) => {
    try {
      const result = await step.do(name, copyConfig, () =>
        copyFiles(stores, mode, keys, now),
      )
      summary.copied += result.copied
      summary.skipped += result.skipped
      failedKeys.push(...result.failedKeys)
    } catch (error) {
      failedKeys.push(...keys)
      logStepFailure(error)
    }
  }

  let cursor = slice.after
  const { through } = slice
  for (let batch = 1, more = true; more; batch += 1) {
    const keys = await step.do(`list files ${batch}`, retried, () =>
      listFilesToCopy(stores.db, mode, { after: cursor, through }),
    )
    more = keys.length === FILE_COPY_BATCH
    cursor = keys.at(-1) ?? cursor
    if (keys.length === 0) break
    await copyBatch(`copy files ${batch}`, keys)
  }

  for (const [index, delay] of RETRY_DELAYS.entries()) {
    if (failedKeys.length === 0) break
    const retry = index + 1
    const keys = failedKeys
    failedKeys = []
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each retry waits for the one before it.
    await step.sleep(`wait before retry ${retry}`, delay)
    for (let start = 0; start < keys.length; start += FILE_COPY_BATCH) {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- workflow steps run in a fixed order.
      await copyBatch(
        `retry ${retry} from ${start + 1}`,
        keys.slice(start, start + FILE_COPY_BATCH),
      )
    }
  }
  summary.failed = failedKeys.length

  await step.do('log summary', () => {
    console.log(
      JSON.stringify({
        event: 'file_backup_done',
        instance: event.instanceId,
        ...summary,
      }),
    )
    return Promise.resolve()
  })
  if (summary.failed > 0 || stepFailed) {
    throw new FileBackupIncompleteError(
      `${summary.failed} file(s) were not copied`,
    )
  }
  return summary
}

async function startInstances(
  workflow: Workflow<FileBackupParams>,
  parentId: string,
  params: { mode: FileBackupSummary['mode']; slice: FileSlice }[],
): Promise<number> {
  const instances = params.map((instanceParams) => ({
    id: createHash('sha256')
      .update(`${parentId}\n${instanceParams.slice.after}`)
      .digest('hex'),
    params: instanceParams,
  }))
  const { errors } = await workflow.createBatch({ instances })
  await Promise.all(
    errors.map(({ index }) => workflow.get(instances[index]!.id)),
  )
  return instances.length
}
