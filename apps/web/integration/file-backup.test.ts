import { describe, expect, test } from 'vitest'
import type { FileBackupSummary } from '../workers/file-backup-workflow'
import { seedRuntimeUser, worker } from './worker-harness'

const FILES = 2_501

async function runFileBackup(mode: 'backup' | 'restore') {
  const env = await worker.getEnv()
  const instances = await worker.introspectWorkflow('FileBackupWorkflow')
  try {
    await env.FILE_BACKUP_WORKFLOW.create({ params: { mode } })
    const first = (await instances.get()).at(0)!
    await first.waitForStatus('complete', { timeout: 60_000 })
    const outputs = [(await first.getOutput()) as FileBackupSummary]
    const started = (await instances.get()).slice(1)
    expect(started).toHaveLength(outputs[0]!.instances_started)
    for (const instance of started) {
      await instance.waitForStatus('complete', { timeout: 60_000 })
      outputs.push((await instance.getOutput()) as FileBackupSummary)
    }
    return outputs
  } finally {
    await instances.dispose()
  }
}

describe('Worker integration harness: file backup', () => {
  test('backs up more files than one instance copies, then restores a deleted object', async () => {
    const owner = {
      workspaceId: 'ws-file-backup',
      userId: 'user-file-backup',
      email: 'file-backup@example.test',
      name: 'File Backup',
      sessionToken: 'file-backup-session',
    }
    await seedRuntimeUser(owner)
    const env = await worker.getEnv()
    const now = '2026-07-30T00:00:00.000Z'
    await env.DB.batch([
      env.DB.prepare("UPDATE workspaces SET plan = 'team' WHERE id = ?").bind(
        owner.workspaceId,
      ),
      env.DB.prepare(
        `INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at)
         VALUES ('container-backup', ?1, 'inbox', ?2, ?2, 'Inbox', ?3, ?3)`,
      ).bind(owner.workspaceId, owner.userId, now),
      env.DB.prepare(
        `INSERT INTO shareables (id, workspace_id, owner_user_id, name, container_id, artifact_kind, visibility, current_version_id, created_at, updated_at)
         VALUES ('share-backup', ?1, ?2, 'site', 'container-backup', 'static_site', 'private', 'version-backup', ?3, ?3)`,
      ).bind(owner.workspaceId, owner.userId, now),
      env.DB.prepare(
        `INSERT INTO versions (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, published_at)
         VALUES ('version-backup', 'share-backup', 'static_site', 'published', '/index.html', 'site/00001', 5, 'sha', ?1, ?2, ?2)`,
      ).bind(owner.userId, now),
      env.DB.prepare(
        `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ?1)
         INSERT INTO version_files (id, version_id, path, r2_key, mime_type, size_bytes, sha256, created_at)
         SELECT printf('file-%05d', i), 'version-backup', printf('/%05d', i), printf('site/%05d', i), 'application/octet-stream', 5, 'sha', ?2 FROM n`,
      ).bind(FILES, now),
    ])
    const keys = Array.from(
      { length: FILES },
      (_, index) => `site/${String(index + 1).padStart(5, '0')}`,
    )
    const queue = keys.values()
    await Promise.all(
      Array.from({ length: 20 }, async () => {
        for (const key of queue) await env.BUCKET.put(key, `body ${key}`)
      }),
    )
    const lost = keys.at(-1)!
    const bytes = crypto.getRandomValues(new Uint8Array(4_096))
    await env.BUCKET.put(lost, bytes, {
      httpMetadata: { contentType: 'application/octet-stream' },
    })

    const backup = await runFileBackup('backup')
    expect(backup.map(({ copied }) => copied)).toEqual([2_500, 1])

    await env.BUCKET.delete(lost)
    const kept = keys[0]!
    await env.BUCKET.put(kept, 'newer body')
    const restore = await runFileBackup('restore')
    expect(restore.map(({ copied }) => copied)).toEqual([0, 1])

    const restored = await env.BUCKET.get(lost)
    expect(restored?.httpMetadata?.contentType).toBe('application/octet-stream')
    expect(new Uint8Array(await restored!.arrayBuffer())).toEqual(bytes)
    expect(await (await env.BUCKET.get(kept))?.text()).toBe('newer body')
  }, 180_000)
})
