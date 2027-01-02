import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { r2OnMemory } from '../app/test/r2-on-memory'
import {
  seedShareable,
  seedWorkspaceMember,
  startWorkerDatabase,
  workerRuntimeEnv,
} from '../app/test/worker-runtime'

vi.mock('cloudflare:workers', async () =>
  (await import('../app/test/worker-runtime')).workerRuntimeModule(),
)

import {
  FileBackupWorkflow,
  type FileBackupParams,
  type FileBackupSummary,
} from './file-backup-workflow'

const SLACK_WEBHOOK = 'https://hooks.slack.com/services/T/B/C'

let sqlite: DatabaseSync
let bucket: R2Bucket
let backupBucket: R2Bucket
let slack: string[]

beforeEach(() => {
  sqlite = startWorkerDatabase()
  bucket = r2OnMemory()
  backupBucket = r2OnMemory()
  slack = []
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    slack.push(String(init.body))
    return new Response('ok')
  })
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function at(day: number): Date {
  return new Date(Date.UTC(2027, 5, 1 + day, 19))
}

async function runInstances({
  day = 0,
  params,
  stepAttempts = 1,
  onSleep = () => {},
}: {
  day?: number
  params?: unknown
  stepAttempts?: number
  onSleep?: () => void
} = {}) {
  const queue: { id: string; params: unknown }[] = [
    { id: `day-${day}`, params },
  ]
  const known = new Set(queue.map(({ id }) => id))
  const workflowBinding = {
    createBatch: async ({
      instances,
    }: {
      instances: { id: string; params: FileBackupParams }[]
    }) => {
      const errors: { index: number; id: string }[] = []
      for (const [index, instance] of instances.entries()) {
        if (known.has(instance.id)) errors.push({ index, id: instance.id })
        else {
          known.add(instance.id)
          queue.push(instance)
        }
      }
      return { created: [], errors }
    },
    get: async (id: string) => {
      if (!known.has(id)) throw new Error('instance.not_found')
      return { id }
    },
  }
  const step = {
    do: async (...args: unknown[]) => {
      const callback = args.at(-1) as () => Promise<unknown>
      let result: unknown
      for (let attempt = 0; attempt < stepAttempts; attempt += 1) {
        result = await callback()
      }
      return result
    },
    sleep: async () => onSleep(),
  }
  const outcomes: PromiseSettledResult<FileBackupSummary>[] = []
  for (const instance of queue) {
    const workflow = Object.assign(
      Object.create(FileBackupWorkflow.prototype) as FileBackupWorkflow,
      {
        env: {
          DB: workerRuntimeEnv.DB,
          BUCKET: bucket,
          BACKUP_BUCKET: backupBucket,
          FILE_BACKUP_WORKFLOW: workflowBinding,
          SLACK_ALERT_WEBHOOK_URL: SLACK_WEBHOOK,
        },
      },
    )
    outcomes.push(
      ...(await Promise.allSettled([
        workflow.run(
          {
            payload: instance.params,
            timestamp: at(day),
            instanceId: instance.id,
            workflowName: 'artifactshare-file-backup',
          } as never,
          step as never,
        ),
      ])),
    )
  }
  return outcomes
}

async function run(options?: Parameters<typeof runInstances>[0]) {
  const outcomes = await runInstances(options)
  expect(outcomes).toHaveLength(1)
  const [outcome] = outcomes
  if (outcome?.status !== 'fulfilled') throw outcome?.reason
  return outcome.value
}

function setPlan(workspaceId: string, plan: string) {
  sqlite
    .prepare('UPDATE workspaces SET plan = ? WHERE id = ?')
    .run(plan, workspaceId)
}

function seedWorkspace(workspaceId: string, plan: string) {
  seedWorkspaceMember(sqlite, { workspaceId, userId: `user-${workspaceId}` })
  setPlan(workspaceId, plan)
}

async function seedFile(workspaceId: string, shareableId: string) {
  seedShareable(sqlite, {
    shareableId,
    workspaceId,
    ownerUserId: `user-${workspaceId}`,
    published: true,
  })
  const key = `v-${shareableId}`
  await bucket.put(key, `body of ${key}`, {
    httpMetadata: { contentType: 'text/markdown; charset=utf-8' },
  })
  return key
}

function addBundleFile(versionId: string, key: string) {
  sqlite
    .prepare(
      `INSERT INTO version_files
         (id, version_id, path, r2_key, mime_type, size_bytes, sha256, created_at)
       VALUES (?, ?, ?, ?, 'text/css', 12, 'sha', '2026-05-26T00:00:00.000Z')`,
    )
    .run(`${versionId}:${key}`, versionId, `/${key}`, key)
}

function deleteFile(shareableId: string) {
  sqlite
    .prepare('UPDATE shareables SET current_version_id = NULL WHERE id = ?')
    .run(shareableId)
  sqlite.prepare('DELETE FROM shareables WHERE id = ?').run(shareableId)
}

async function seedMeeting(workspaceId: string, shareableId: string) {
  await seedFile(workspaceId, shareableId)
  const key = `meetings/${shareableId}/a.json`
  sqlite
    .prepare(
      `INSERT INTO meetings
         (shareable_id, recorder_user_id, started_at, seconds, updated_at, r2_key)
       VALUES (?, ?, '2026-05-26', 60, '2026-05-26', ?)`,
    )
    .run(shareableId, `user-${workspaceId}`, key)
  await bucket.put(key, `text of ${shareableId}`)
  return key
}

async function keysOf(target: R2Bucket) {
  return (await target.list()).objects.map((object) => object.key)
}

async function textOf(target: R2Bucket, key: string) {
  return (await target.get(key))?.text()
}

function failReadsOf(target: R2Bucket, failing: string) {
  const get = target.get.bind(target) as (key: string) => Promise<never>
  target.get = ((key: string) =>
    key === failing
      ? Promise.reject(new Error('connection lost'))
      : get(key)) as R2Bucket['get']
  return () => {
    target.get = get as R2Bucket['get']
  }
}

describe('file backup', () => {
  test('copies the published files of paid workspaces only', async () => {
    seedWorkspace('free', 'free')
    seedWorkspace('plus', 'plus')
    seedWorkspace('team', 'team')
    await seedFile('free', 'a')
    await seedFile('plus', 'b')
    await seedFile('team', 'c')
    addBundleFile('v-c', 'bundle/style.css')
    await bucket.put('bundle/style.css', 'body {}')
    await seedFile('team', 'd')
    sqlite
      .prepare("UPDATE versions SET status = 'blocked' WHERE id = 'v-d'")
      .run()

    await expect(run()).resolves.toMatchObject({ copied: 3, failed: 0 })

    expect(await keysOf(backupBucket)).toEqual([
      'files/bundle/style.css',
      'files/v-b',
      'files/v-c',
    ])
    expect(await textOf(backupBucket, 'files/v-b')).toBe('body of v-b')
    expect(await backupBucket.head('files/v-b')).toMatchObject({
      storageClass: 'Standard',
      httpMetadata: { contentType: 'text/markdown; charset=utf-8' },
    })
    expect(slack).toEqual([])
  })

  test('copies the text of the meetings of paid workspaces, and restores it', async () => {
    seedWorkspace('free', 'free')
    seedWorkspace('team', 'team')
    await seedMeeting('free', 'a')
    const key = await seedMeeting('team', 'b')
    await run({ day: 0 })
    expect(await keysOf(backupBucket)).toEqual([`files/${key}`, 'files/v-b'])

    await bucket.delete(key)
    await run({ day: 1, params: { mode: 'restore' } })
    expect(await textOf(bucket, key)).toBe('text of b')

    deleteFile('b')
    await run({ day: 2 })
    await run({ day: 32 })
    expect(await keysOf(backupBucket)).toEqual([])
  })

  test('moves copies made before the switch to standard storage, and can restore them until then', async () => {
    seedWorkspace('team', 'team')
    await seedFile('team', 'a')
    await seedFile('team', 'b')
    await run({ day: 0 })
    for (const key of ['files/v-a', 'files/v-b']) {
      await backupBucket.put(key, `body of ${key.slice(6)}`, {
        storageClass: 'InfrequentAccess',
      })
    }
    sqlite
      .prepare("UPDATE file_backups SET copied_at = '2026-12-31T19:00:00.000Z'")
      .run()
    await bucket.delete('v-b')

    await expect(run({ day: 1 })).resolves.toMatchObject({
      copied: 1,
      skipped: 1,
      failed: 0,
    })
    expect(await backupBucket.head('files/v-a')).toMatchObject({
      storageClass: 'Standard',
    })
    await run({ day: 1, params: { mode: 'restore' } })
    expect(await textOf(bucket, 'v-b')).toBe('body of v-b')

    await expect(run({ day: 2 })).resolves.toMatchObject({ copied: 1 })
    await expect(run({ day: 3 })).resolves.toMatchObject({ copied: 0 })
  })

  test('copies nothing again on the next run', async () => {
    seedWorkspace('team', 'team')
    await seedFile('team', 'a')
    await run({ day: 0 })
    await expect(run({ day: 1 })).resolves.toMatchObject({ copied: 0 })
    await seedFile('team', 'b')
    await expect(run({ day: 2 })).resolves.toMatchObject({ copied: 1 })
  })

  test('copies the existing files of a workspace that starts to pay', async () => {
    seedWorkspace('ws', 'free')
    await seedFile('ws', 'a')
    await run({ day: 0 })
    expect(await keysOf(backupBucket)).toEqual([])
    setPlan('ws', 'plus')
    await run({ day: 1 })
    expect(await keysOf(backupBucket)).toEqual(['files/v-a'])
  })

  test('keeps copies for 30 days after a downgrade or a delete', async () => {
    seedWorkspace('downgraded', 'plus')
    seedWorkspace('team', 'team')
    await seedFile('downgraded', 'a')
    await seedFile('team', 'b')
    await seedFile('team', 'kept')
    await run({ day: 0 })
    setPlan('downgraded', 'free')
    deleteFile('b')
    await run({ day: 1 })
    await run({ day: 30 })
    expect(await keysOf(backupBucket)).toEqual([
      'files/v-a',
      'files/v-b',
      'files/v-kept',
    ])
    await expect(run({ day: 31 })).resolves.toMatchObject({ expired: 2 })
    expect(await keysOf(backupBucket)).toEqual(['files/v-kept'])
  })

  test('keeps the copy of a file that comes back within 30 days', async () => {
    seedWorkspace('ws', 'plus')
    await seedFile('ws', 'a')
    await run({ day: 0 })
    setPlan('ws', 'free')
    await run({ day: 1 })
    setPlan('ws', 'team')
    await expect(run({ day: 20 })).resolves.toMatchObject({ copied: 0 })
    await run({ day: 40 })
    setPlan('ws', 'free')
    await run({ day: 41 })
    await run({ day: 70 })
    expect(await keysOf(backupBucket)).toEqual(['files/v-a'])
  })

  test('keeps a key while any version still uses it', async () => {
    seedWorkspace('team', 'team')
    await seedFile('team', 'first')
    await seedFile('team', 'second')
    addBundleFile('v-first', 'shared.css')
    addBundleFile('v-second', 'shared.css')
    await bucket.put('shared.css', 'body {}')
    await run({ day: 0 })
    deleteFile('first')
    await run({ day: 1 })
    await run({ day: 40 })
    expect(await keysOf(backupBucket)).toEqual([
      'files/shared.css',
      'files/v-second',
    ])
  })

  test('copies the other files when one fails, alerts, and retries it on the next run', async () => {
    seedWorkspace('team', 'team')
    await seedFile('team', 'a')
    await seedFile('team', 'b')
    await seedFile('team', 'c')
    const recover = failReadsOf(bucket, 'v-b')

    const [outcome] = await runInstances({ day: 0 })

    expect(outcome).toMatchObject({
      status: 'rejected',
      reason: { name: 'FileBackupIncompleteError' },
    })
    expect(await keysOf(backupBucket)).toEqual(['files/v-a', 'files/v-c'])
    expect(slack).toHaveLength(1)
    expect(slack[0]).toContain('artifactshare-file-backup')
    recover()
    await expect(run({ day: 1 })).resolves.toMatchObject({ copied: 1 })
    expect(await textOf(backupBucket, 'files/v-b')).toBe('body of v-b')
  })

  test('copies a file that fails for a while without an alert', async () => {
    seedWorkspace('team', 'team')
    await seedFile('team', 'a')
    await seedFile('team', 'b')
    const recover = failReadsOf(bucket, 'v-b')
    const onSleep = vi.fn(() => {
      if (onSleep.mock.calls.length === 2) recover()
    })

    await expect(run({ onSleep })).resolves.toMatchObject({
      copied: 2,
      failed: 0,
    })
    expect(await keysOf(backupBucket)).toEqual(['files/v-a', 'files/v-b'])
    expect(slack).toEqual([])
  })

  test('does not alert about a file whose object is already gone', async () => {
    seedWorkspace('team', 'team')
    await seedFile('team', 'a')
    await seedFile('team', 'deleted')
    await bucket.delete('v-deleted')
    await expect(run()).resolves.toMatchObject({
      copied: 1,
      skipped: 1,
      failed: 0,
    })
    expect(await keysOf(backupBucket)).toEqual(['files/v-a'])
    expect(slack).toEqual([])
  })

  test('copies a file again when it comes back after an expiry that stopped halfway', async () => {
    seedWorkspace('ws', 'plus')
    await seedFile('ws', 'a')
    await run({ day: 0 })
    setPlan('ws', 'free')
    await run({ day: 1 })
    const deleteObjects = backupBucket.delete.bind(backupBucket)
    backupBucket.delete = async (keys) => {
      await deleteObjects(keys)
      throw new Error('connection lost')
    }
    const [stopped] = await runInstances({ day: 31 })
    expect(stopped?.status).toBe('rejected')
    backupBucket.delete = deleteObjects
    setPlan('ws', 'plus')
    await run({ day: 32 })
    expect(await keysOf(backupBucket)).toEqual(['files/v-a'])
  })

  test('spreads a large run over instances that the first one starts, also past a failed file', async () => {
    seedWorkspace('team', 'team')
    await seedFile('team', 'a')
    const names = Array.from(
      { length: 5_100 },
      (_, index) => `bundle/${String(index).padStart(4, '0')}.css`,
    )
    for (const name of names) {
      addBundleFile('v-a', name)
      await bucket.put(name, name)
    }
    failReadsOf(bucket, 'bundle/0007.css')

    const outcomes = await runInstances({ stepAttempts: 2 })

    expect(outcomes.map(({ status }) => status)).toEqual([
      'rejected',
      'fulfilled',
      'fulfilled',
    ])
    expect(
      outcomes.map((outcome) =>
        outcome.status === 'fulfilled' ? outcome.value : null,
      ),
    ).toMatchObject([
      null,
      { copied: 2_500, instances_started: 0 },
      { copied: 101, instances_started: 0 },
    ])
    expect(await keysOf(backupBucket)).toEqual([
      ...names
        .filter((name) => name !== 'bundle/0007.css')
        .map((name) => `files/${name}`),
      'files/v-a',
    ])
  }, 30_000)

  test.each([{ mode: 'restor' }, { mdoe: 'restore' }, 'restore'])(
    'rejects the params %j without copying',
    async (params) => {
      seedWorkspace('team', 'team')
      await seedFile('team', 'a')
      const [outcome] = await runInstances({ params })
      expect(outcome?.status).toBe('rejected')
      expect(await keysOf(backupBucket)).toEqual([])
      expect(slack).toHaveLength(1)
    },
  )
})

describe('file restore', () => {
  test('brings back only missing files that a version still uses', async () => {
    seedWorkspace('team', 'team')
    seedWorkspace('downgraded', 'plus')
    await seedFile('team', 'lost')
    await seedFile('team', 'present')
    await seedFile('team', 'deleted')
    await seedFile('downgraded', 'free')
    await run({ day: 0 })
    setPlan('downgraded', 'free')
    deleteFile('deleted')
    await bucket.delete(['v-lost', 'v-deleted', 'v-free'])
    await bucket.put('v-present', 'newer body')

    await expect(
      run({ day: 1, params: { mode: 'restore' } }),
    ).resolves.toMatchObject({ copied: 2, skipped: 1, failed: 0 })

    expect(await keysOf(bucket)).toEqual(['v-free', 'v-lost', 'v-present'])
    expect(await textOf(bucket, 'v-lost')).toBe('body of v-lost')
    expect(await bucket.head('v-lost')).toMatchObject({
      storageClass: 'Standard',
      httpMetadata: { contentType: 'text/markdown; charset=utf-8' },
    })
    expect(await textOf(bucket, 'v-present')).toBe('newer body')
  })

  test('does not overwrite a file that appears while the restore runs', async () => {
    seedWorkspace('team', 'team')
    await seedFile('team', 'a')
    await run({ day: 0 })
    await bucket.delete('v-a')
    const head = bucket.head.bind(bucket)
    bucket.head = async (key) => {
      const found = await head(key)
      await bucket.put(key, 'written meanwhile')
      return found
    }
    await expect(
      run({ day: 1, params: { mode: 'restore' } }),
    ).resolves.toMatchObject({ copied: 0, skipped: 1 })
    expect(await textOf(bucket, 'v-a')).toBe('written meanwhile')
  })
})
