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
  listFilesToCopy,
  trackPaidFiles,
} from '../app/services/file-backup.server'
import { notifyWorkflowFailure } from './workflow-failure-alert'

const paramsSchema = z.strictObject({
  mode: z.enum(['backup', 'restore']).default('backup'),
  after: z.string().min(1).optional(),
})

export type FileBackupParams = z.input<typeof paramsSchema>

const COPY_BATCHES_PER_INSTANCE = 25

const retried = {
  retries: { limit: 5, delay: '10 seconds', backoff: 'exponential' },
  timeout: '5 minutes',
} as const
const copyConfig = {
  retries: { limit: 2, delay: '10 seconds', backoff: 'exponential' },
  timeout: '15 minutes',
} as const

export interface FileBackupSummary {
  mode: 'backup' | 'restore'
  copied: number
  skipped: number
  failed: number
  expired: number
  next_instance: string | null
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
          title: 'Artifact Share file backup workflow failed',
          summary: `The run did not copy every file. See the file_backup logs of instance ${event.instanceId}.`,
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
  const { mode, after } = paramsSchema.parse(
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
    next_instance: null,
  }
  let stepFailed = false
  const continueAfterFailure = (error: unknown) => {
    stepFailed = true
    console.error('file_backup_step_failed', {
      instance: event.instanceId,
      error: error instanceof Error ? error.message : String(error),
    })
  }

  if (mode === 'backup' && after === undefined) {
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

  let cursor = after ?? ''
  let more = true
  for (let batch = 1; more && batch <= COPY_BATCHES_PER_INSTANCE; batch += 1) {
    const keys = await step.do(`list files ${batch}`, retried, () =>
      listFilesToCopy(stores.db, mode, cursor),
    )
    more = keys.length === FILE_COPY_BATCH
    cursor = keys.at(-1) ?? cursor
    if (keys.length === 0) break
    try {
      const counts = await step.do(`copy files ${batch}`, copyConfig, () =>
        copyFiles(stores, mode, keys, now),
      )
      summary.copied += counts.copied
      summary.skipped += counts.skipped
      summary.failed += counts.failed
    } catch (error) {
      summary.failed += keys.length
      continueAfterFailure(error)
    }
  }

  if (more) {
    summary.next_instance = await step.do('start next instance', retried, () =>
      startNextInstance(env.FILE_BACKUP_WORKFLOW, event.instanceId, {
        mode,
        after: cursor,
      }),
    )
  }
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

async function startNextInstance(
  workflow: Workflow<FileBackupParams>,
  instanceId: string,
  params: FileBackupParams,
): Promise<string> {
  const id = createHash('sha256')
    .update(`${instanceId}\n${params.after}`)
    .digest('hex')
  const { errors } = await workflow.createBatch({ instances: [{ id, params }] })
  if (errors.length > 0) await workflow.get(id)
  return id
}
