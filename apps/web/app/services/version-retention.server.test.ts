import { previewRetention, saveRetention } from './retention-settings.server'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createD1BatchFixture } from '~/test/d1-batch-mock'
import { loadViewerRevisitContext } from './viewer/viewer-revisit.server'
import {
  currentVersionNumberSelect,
  latestPublishedAtSelect,
  versionCountSelect,
} from './home/home.server'
import { projectFileRowsQuery } from '~/routes/_protected/+lib/project-subpage.server'
import { testProjectAccess } from '~/test/project-access'
import { loadCommentThreads } from '~/modules/comment'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import {
  hasExtraProtectedCurrentVersion,
  pruneVersions,
  pruneVersionsAfterPublish,
} from './version-retention.server'

const deleteObject = vi.hoisted(() => vi.fn().mockResolvedValue(undefined))
vi.mock('cloudflare:workers', () => ({
  env: { BUCKET: { delete: deleteObject } },
}))
let db: ReturnType<typeof createMigratedInMemoryDb>['db']
let sqlite: ReturnType<typeof createMigratedInMemoryDb>['sqlite']
const sqliteRef: {
  current: typeof sqlite | null
  beforeNextBatch?: (() => void) | null
  afterNextBatch?: (() => void) | null
} = { current: null }
beforeEach(() => {
  ;({ db, sqlite } = createD1BatchFixture({ sqlite: sqliteRef }))
  sqliteRef.current = sqlite
  seed()
})
afterEach(async () => {
  deleteObject.mockReset().mockResolvedValue(undefined)
  await db.destroy()
  sqliteRef.current = null
  sqliteRef.beforeNextBatch = null
  sqliteRef.afterNextBatch = null
})

function seed() {
  sqlite.exec(`
    INSERT INTO workspaces (id, name, created_at, storage_used_bytes) VALUES ('ws1', 'Workspace', '2026-09-01', 40);
    INSERT INTO users (id, email, name, created_at, updated_at, workspace_id)
      VALUES ('u1', 'author@example.com', 'Author', '2026-09-01', '2026-09-01', 'ws1');
    INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at)
      VALUES ('c1', 'ws1', 'inbox', 'u1', 'u1', 'Home', '2026-09-01', '2026-09-01');
    INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, created_at, updated_at, container_id)
      VALUES ('s1', 'ws1', 'u1', 'Report', 'html_page', 'private', '2026-09-01', '2026-09-01', 'c1');
  `)
  for (let i = 1; i <= 4; i++) {
    sqlite
      .prepare(`INSERT INTO versions (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, published_at)
      VALUES (?, 's1', 'html_page', 'published', '/index.html', ?, 10, 'hash', 'u1', ?, ?)`)
      .run(`v${i}`, `key${i}`, `2026-09-0${i}`, `2026-09-0${i}`)
  }
  sqlite.exec("UPDATE shareables SET current_version_id = 'v4' WHERE id = 's1'")
}

test('retention removes old versions and quota, preserves numbers, and clears to keep all', async () => {
  expect(await pruneVersions(db, 's1')).toBe(0)
  sqlite.exec('UPDATE shareables SET retain_versions = 2')
  expect(await pruneVersions(db, 's1')).toBe(2)
  expect(
    sqlite.prepare('SELECT id, number FROM versions ORDER BY number').all(),
  ).toEqual([
    { id: 'v3', number: 3 },
    { id: 'v4', number: 4 },
  ])
  expect(
    sqlite.prepare('SELECT storage_used_bytes AS bytes FROM workspaces').get(),
  ).toEqual({ bytes: 20 })
  expect(deleteObject.mock.calls.flat(2)).toEqual(['key1', 'key2'])
  sqlite.exec('UPDATE shareables SET retain_versions = 1')
  expect(await pruneVersions(db, 's1')).toBe(1)
  expect(await pruneVersions(db, 's1')).toBe(0)
  sqlite.exec(`INSERT INTO versions (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, published_at)
    VALUES ('v5', 's1', 'html_page', 'published', '/index.html', 'key5', 10, 'hash', 'u1', '2026-09-05', '2026-09-05');
    UPDATE shareables SET current_version_id = 'v5', retain_versions = NULL;
    UPDATE workspaces SET storage_used_bytes = storage_used_bytes + 10;`)
  expect(await pruneVersions(db, 's1')).toBe(0)
  expect(
    sqlite.prepare("SELECT number FROM versions WHERE id = 'v5'").get(),
  ).toEqual({ number: 5 })
  // A current pointer takes precedence even if it points to an older version.
  sqlite.exec(
    "UPDATE shareables SET current_version_id = 'v4', retain_versions = 1",
  )
  deleteObject.mockRejectedValueOnce(new Error('bucket unavailable'))
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  expect(await pruneVersions(db, 's1')).toBe(1)
  expect(log).toHaveBeenCalledWith(
    expect.objectContaining({
      operation: 'r2_orphan_after_version_retention',
      r2_key: 'key5',
    }),
  )
  expect(sqlite.prepare('SELECT id, number FROM versions').all()).toEqual([
    { id: 'v4', number: 4 },
  ])
  expect(
    sqlite.prepare('SELECT storage_used_bytes AS bytes FROM workspaces').get(),
  ).toEqual({ bytes: 10 })
  log.mockRestore()
})

test('pruned anchors retain their quoted text and comment messages', async () => {
  sqlite.exec(`
    INSERT INTO comment_threads (id, shareable_id, status, created_by_id, created_at, updated_at) VALUES ('t1', 's1', 'open', 'u1', '2026-09-04', '2026-09-04');
    INSERT INTO comment_messages (id, thread_id, body, created_by_id, created_at, updated_at) VALUES ('m1', 't1', 'Please correct this', 'u1', '2026-09-04', '2026-09-04');
    INSERT INTO comment_anchors (id, thread_id, version_id, target_path, quoted_text, prefix_text, suffix_text, text_start, text_end, created_at) VALUES ('a1', 't1', 'v1', '/index.html', 'Original data', '', '', 0, 13, '2026-09-04');
    UPDATE shareables SET retain_versions = 1;
  `)
  expect(await pruneVersions(db, 's1')).toBe(3)
  const threads = await loadCommentThreads(
    db,
    {
      shareableId: 's1',
      workspaceId: 'ws1',
      ownerUserId: 'u1',
      visibility: 'private',
      linkExpiresAt: null,
      currentVersionId: 'v4',
      artifactKind: 'html_page',
      entrypointPath: '/index.html',
      r2Key: 'key4',
      isOwner: true,
      isWorkspaceAdmin: false,
    },
    { id: 'u1' },
  )
  expect(threads).toHaveLength(1)
  expect(threads[0]).toMatchObject({
    subject: { kind: 'text', quotedText: 'Original data', versionId: null },
    messages: [expect.objectContaining({ body: 'Please correct this' })],
  })
  expect(sqlite.prepare('PRAGMA foreign_key_check').all()).toEqual([])
})

test('rechecks changed current pointers before deleting objects or releasing quota', async () => {
  sqlite.exec('UPDATE shareables SET retain_versions = 1')
  sqliteRef.beforeNextBatch = () => {
    sqlite.exec("UPDATE shareables SET current_version_id = 'v1'")
  }
  expect(await pruneVersions(db, 's1')).toBe(3)
  expect(sqlite.prepare('SELECT id FROM versions').all()).toEqual([
    { id: 'v1' },
  ])
  expect(deleteObject.mock.calls.flat(2)).not.toContain('key1')
  expect(
    sqlite.prepare('SELECT storage_used_bytes FROM workspaces').get(),
  ).toEqual({ storage_used_bytes: 10 })
})

test.each([false, true])(
  'reselects after a fully invalidated batch while respecting confirmation: %s',
  async (confirmed) => {
    sqlite.exec('UPDATE shareables SET retain_versions = 3')
    const preview = await previewRetention(db, 's1', 'u1', 3)
    sqliteRef.beforeNextBatch = () => {
      sqlite.exec("UPDATE shareables SET current_version_id = 'v1'")
    }
    expect(
      await pruneVersions(db, 's1', confirmed ? preview!.snapshot : undefined),
    ).toBe(confirmed ? 0 : 1)
    expect(sqlite.prepare('SELECT id FROM versions ORDER BY id').all()).toEqual(
      (confirmed ? ['v1', 'v2', 'v3', 'v4'] : ['v1', 'v3', 'v4']).map((id) => ({
        id,
      })),
    )
    expect(
      sqlite
        .prepare('SELECT version_id FROM version_retention_tombstones')
        .all(),
    ).toEqual(confirmed ? [] : [{ version_id: 'v2' }])
    expect(
      sqlite.prepare('SELECT storage_used_bytes FROM workspaces').get(),
    ).toEqual({ storage_used_bytes: confirmed ? 40 : 30 })
    expect(deleteObject.mock.calls.flat(2)).toEqual(confirmed ? [] : ['key2'])
  },
)

test('a concurrent clear prevents both deletion and quota release', async () => {
  sqlite.exec('UPDATE shareables SET retain_versions = 1')
  sqliteRef.beforeNextBatch = () => {
    sqlite.exec('UPDATE shareables SET retain_versions = NULL')
  }
  expect(await pruneVersions(db, 's1')).toBe(0)
  expect(sqlite.prepare('SELECT COUNT(*) AS n FROM versions').get()).toEqual({
    n: 4,
  })
  expect(deleteObject).not.toHaveBeenCalled()
  expect(
    sqlite.prepare('SELECT storage_used_bytes FROM workspaces').get(),
  ).toEqual({ storage_used_bytes: 40 })
})

test('protects versions referenced as current by any artifact', async () => {
  sqlite.exec(`INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, created_at, updated_at, container_id, current_version_id)
    VALUES ('s2', 'ws1', 'u1', 'Other', 'html_page', 'private', '2026-09-01', '2026-09-01', 'c1', 'v1');
    UPDATE shareables SET retain_versions = 1 WHERE id = 's1';`)
  expect(await pruneVersions(db, 's1')).toBe(2)
  expect(sqlite.prepare('SELECT id FROM versions ORDER BY id').all()).toEqual([
    { id: 'v1' },
    { id: 'v4' },
  ])
  expect(deleteObject.mock.calls.flat(2)).not.toContain('key1')
})

test('large histories are pruned in bounded batches and quota is released once', async () => {
  const insert =
    sqlite.prepare(`INSERT INTO versions (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, published_at)
    VALUES (?, 's1', 'html_page', 'published', '/index.html', ?, 10, 'hash', 'u1', '2026-09-05', '2026-09-05')`)
  for (let n = 5; n <= 505; n++) insert.run(`v${n}`, `key${n}`)
  sqlite.exec(
    "UPDATE shareables SET retain_versions = 2, current_version_id = 'v505'; UPDATE workspaces SET storage_used_bytes = 5050",
  )
  let active = 0
  let peak = 0
  deleteObject.mockImplementation(async () => {
    active++
    peak = Math.max(peak, active)
    await new Promise((resolve) => setTimeout(resolve, 0))
    active--
  })
  const referenceLookups = vi.spyOn(db, 'selectFrom')
  expect(await pruneVersions(db, 's1')).toBe(503)
  expect(
    referenceLookups.mock.calls.filter(([table]) => table === 'version_files'),
  ).toHaveLength(18)
  referenceLookups.mockRestore()
  expect(new Set(deleteObject.mock.calls.flat(2)).size).toBe(503)
  expect(peak).toBeGreaterThan(1)
  expect(peak).toBeLessThanOrEqual(8)
  expect(
    sqlite.prepare('SELECT number FROM versions ORDER BY number').all(),
  ).toEqual([{ number: 504 }, { number: 505 }])
  expect(
    sqlite.prepare('SELECT storage_used_bytes FROM workspaces').get(),
  ).toEqual({ storage_used_bytes: 20 })
  expect(await pruneVersions(db, 's1')).toBe(0)
  expect(deleteObject).toHaveBeenCalledTimes(11)
})

test('home, project and revisit numbers survive pruning, and a deleted revisit boundary falls back', async () => {
  sqlite.exec(`INSERT INTO users (id, email, name, created_at, updated_at, workspace_id) VALUES ('u2', 'viewer@example.com', 'Viewer', '2026-09-01', '2026-09-01', 'ws1');
    INSERT INTO shareable_viewer_recency (shareable_id, viewer_user_id, first_viewed_at, last_viewed_at, version_seen_through_at) VALUES ('s1', 'u2', '2026-09-03', '2026-09-03', '2026-09-03');
    UPDATE shareables SET retain_versions = 2;`)
  await pruneVersions(db, 's1')
  expect(
    await db
      .selectFrom('shareables')
      .select(versionCountSelect)
      .where('id', '=', 's1')
      .executeTakeFirstOrThrow(),
  ).toEqual({ version_count: 4 })
  expect(
    (
      await projectFileRowsQuery(db, testProjectAccess('c1', 'u1'), {
        id: 'u1',
      }).execute()
    )[0],
  ).toMatchObject({
    version_count: 4,
  })
  const versions = (
    await db.selectFrom('versions').select(['id', 'number']).execute()
  ).map((row) => ({ id: row.id, ordinal: row.number! }))
  const input = {
    shareableId: 's1',
    viewerUserId: 'u2',
    currentVersionId: 'v4',
    versions,
  }
  expect(await loadViewerRevisitContext(db, input)).toMatchObject({
    version: { kind: 'ordinal', from: 3, to: 4 },
  })
  sqlite.exec('UPDATE shareables SET retain_versions = 1')
  await pruneVersions(db, 's1')
  expect(
    await loadViewerRevisitContext(db, {
      ...input,
      versions: versions.filter((row) => row.id === 'v4'),
    }),
  ).toMatchObject({ version: { kind: 'fallback' } })
})

test('a post-publication lookup failure is logged without rejecting committed success', async () => {
  const error = new Error('transient lookup failure')
  const lookup = vi.spyOn(db, 'selectFrom').mockImplementationOnce(() => {
    throw error
  })
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  try {
    await expect(pruneVersionsAfterPublish(db, 's1')).resolves.toBeUndefined()
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'version_retention_after_publish_failed',
        cause: 'Error',
        shareable_id: 's1',
      }),
    )
    expect(JSON.stringify(log.mock.calls)).not.toContain(error.message)
  } finally {
    lookup.mockRestore()
    log.mockRestore()
  }
})

test('shared file and entrypoint references survive pruning and are debited once across batches', async () => {
  sqlite.exec(`
    UPDATE versions SET artifact_kind = 'static_site', r2_key = 'shared-index', size_bytes = 20;
    UPDATE shareables SET artifact_kind = 'static_site', retain_versions = 1;
    UPDATE workspaces SET storage_used_bytes = 50;
  `)
  const insertFile = sqlite.prepare(
    `INSERT INTO version_files (id, version_id, path, r2_key, size_bytes, sha256, mime_type, created_at) VALUES (?, ?, ?, ?, 10, 'hash', 'text/html', '2026-09-01')`,
  )
  for (let i = 1; i <= 4; i++) {
    insertFile.run(`index-${i}`, `v${i}`, '/index.html', 'shared-index')
    insertFile.run(`data-${i}`, `v${i}`, '/data.json', `data-${i}`)
  }
  // More than one pruning batch, all sharing the same physical entrypoint.
  for (let i = 5; i <= 90; i++) {
    sqlite
      .prepare(
        `INSERT INTO versions (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, published_at) VALUES (?, 's1', 'static_site', 'published', '/index.html', 'shared-index', 10, 'hash', 'u1', '2026-09-01', '2026-09-01')`,
      )
      .run(`v${i}`)
    insertFile.run(`index-${i}`, `v${i}`, '/index.html', 'shared-index')
  }
  expect(await pruneVersions(db, 's1')).toBe(89)
  expect(
    sqlite.prepare('SELECT storage_used_bytes AS bytes FROM workspaces').get(),
  ).toEqual({ bytes: 20 })
  expect(deleteObject.mock.calls.flat(2).sort()).toEqual([
    'data-1',
    'data-2',
    'data-3',
  ])
  expect(await pruneVersions(db, 's1')).toBe(0)
  expect(
    sqlite
      .prepare(
        'SELECT r2_key FROM version_files WHERE version_id = ? ORDER BY path',
      )
      .all('v4'),
  ).toEqual([{ r2_key: 'data-4' }, { r2_key: 'shared-index' }])
})

test('remaining versions-only references protect objects even without a file row', async () => {
  sqlite.exec(`UPDATE versions SET r2_key = 'shared' WHERE id IN ('v1', 'v4');
    UPDATE workspaces SET storage_used_bytes = 30;
    UPDATE shareables SET retain_versions = 1;`)
  expect(await pruneVersions(db, 's1')).toBe(3)
  expect(deleteObject.mock.calls.flat(2).sort()).toEqual(['key2', 'key3'])
  expect(
    sqlite.prepare('SELECT storage_used_bytes AS bytes FROM workspaces').get(),
  ).toEqual({ bytes: 10 })
})

test('retention writes minimal unique tombstones only for deleted versions and cascades with the file', async () => {
  sqlite.exec('UPDATE shareables SET retain_versions = 2')
  await pruneVersions(db, 's1')
  await pruneVersions(db, 's1')
  const rows = await db
    .selectFrom('version_retention_tombstones')
    .selectAll()
    .orderBy('version_number')
    .execute()
  expect(rows).toEqual([
    {
      version_id: 'v1',
      shareable_id: 's1',
      version_number: 1,
      removed_at: expect.any(String),
    },
    {
      version_id: 'v2',
      shareable_id: 's1',
      version_number: 2,
      removed_at: expect.any(String),
    },
  ])
  expect(() =>
    sqlite.exec(
      'INSERT INTO version_retention_tombstones SELECT * FROM version_retention_tombstones',
    ),
  ).toThrow()
  sqlite.exec("DELETE FROM shareables WHERE id = 's1'")
  expect(
    await db.selectFrom('version_retention_tombstones').selectAll().execute(),
  ).toEqual([])
})

test.each(['INSERT ON version_retention_tombstones', 'DELETE ON versions'])(
  'failed %s rolls back tombstones, versions and quota',
  async (event) => {
    sqlite.exec(`UPDATE shareables SET retain_versions = 1;
    CREATE TRIGGER fail_retention BEFORE ${event} BEGIN SELECT RAISE(ABORT, 'injected failure'); END;`)
    await expect(pruneVersions(db, 's1')).rejects.toThrow('injected failure')
    expect(
      await db.selectFrom('version_retention_tombstones').selectAll().execute(),
    ).toEqual([])
    expect(await db.selectFrom('versions').select('id').execute()).toHaveLength(
      4,
    )
    expect(
      await db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .executeTakeFirst(),
    ).toEqual({ storage_used_bytes: 40 })
  },
)

test('preview is nonmutating, uses full eligibility, and a confirmed save matches pruning', async () => {
  const preview = await previewRetention(db, 's1', 'u1', 2)
  expect(preview).toMatchObject({ stored: null, proposed: 2, count: 2 })
  expect(JSON.parse(preview!.snapshot)).toMatchObject({
    versions: [
      ['v1', 1, 'published', '2026-09-01', null],
      ['v2', 2, 'published', '2026-09-02', null],
      ['v3', 3, 'published', '2026-09-03', null],
      ['v4', 4, 'published', '2026-09-04', null],
    ],
    references: null,
    eligible: ['v1', 'v2'],
  })
  expect(await db.selectFrom('versions').select('id').execute()).toHaveLength(4)
  expect(await saveRetention(db, 's1', 'u1', 2, preview!.snapshot)).toEqual({
    retain_versions: 2,
    deleted_versions: 2,
  })
  expect(await previewRetention(db, 's1', 'u1', null)).toMatchObject({
    stored: 2,
    proposed: null,
    count: 0,
  })
  expect(await saveRetention(db, 's1', 'u1', null)).toEqual({
    retain_versions: null,
    deleted_versions: 0,
  })
  expect(await previewRetention(db, 's1', 'u2', 1)).toBeNull()
  expect(await saveRetention(db, 's1', 'u2', 1)).toBeNull()
})

test.each([
  "UPDATE shareables SET current_version_id = 'v1'",
  'UPDATE shareables SET retain_versions = 3',
  "INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at) VALUES ('ws1', 'u1', 'member', 'removed', '2026-09-01', '2026-09-01')",
  "UPDATE versions SET published_at = '2026-09-06' WHERE id = 'v1'",
])('browser guard refuses a concurrent change: %s', async (change) => {
  const preview = await previewRetention(db, 's1', 'u1', 1)
  sqliteRef.beforeNextBatch = () => {
    sqlite.exec(change)
  }
  expect(await saveRetention(db, 's1', 'u1', 1, preview!.snapshot)).toBeNull()
  expect(await db.selectFrom('versions').select('id').execute()).toHaveLength(4)
  expect(
    await db.selectFrom('version_retention_tombstones').selectAll().execute(),
  ).toEqual([])
})

test('browser confirmation covers full histories without counting drafts or foreign current references', async () => {
  const insert = sqlite.prepare(
    `INSERT INTO versions (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, published_at) VALUES (?, 's1', 'html_page', ?, '/index.html', ?, 10, 'hash', 'u1', '2026-09-05', ?)`,
  )
  for (let n = 5; n <= 105; n++)
    insert.run(`v${n}`, 'published', `key${n}`, '2026-09-05')
  insert.run('draft', 'uploading', 'draft-key', null)
  sqlite.exec(`UPDATE shareables SET current_version_id = 'v105'; UPDATE workspaces SET storage_used_bytes = 1060;
    INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, created_at, updated_at, container_id, current_version_id) VALUES ('s2', 'ws1', 'u1', 'Other', 'html_page', 'private', '2026-09-01', '2026-09-01', 'c1', 'v1');`)
  const preview = await previewRetention(db, 's1', 'u1', 2)
  expect(preview?.count).toBe(102)
  expect(await saveRetention(db, 's1', 'u1', 2, preview!.snapshot)).toEqual({
    retain_versions: 2,
    deleted_versions: 102,
  })
  expect(
    await db.selectFrom('versions').select('id').orderBy('id').execute(),
  ).toEqual([{ id: 'draft' }, { id: 'v1' }, { id: 'v104' }, { id: 'v105' }])
  expect(
    await db
      .selectFrom('version_retention_tombstones')
      .select('version_id')
      .execute(),
  ).toHaveLength(102)
})

test('a pointer move after accepting a browser setting never adds unconfirmed removals', async () => {
  const preview = await previewRetention(db, 's1', 'u1', 1)
  sqliteRef.afterNextBatch = () => {
    sqlite.exec("UPDATE shareables SET current_version_id = 'v1'")
  }
  expect(await saveRetention(db, 's1', 'u1', 1, preview!.snapshot)).toEqual({
    retain_versions: 1,
    deleted_versions: 2,
  })
  expect(
    await db.selectFrom('versions').select('id').orderBy('id').execute(),
  ).toEqual([{ id: 'v1' }, { id: 'v4' }])
  expect(
    await db
      .selectFrom('version_retention_tombstones')
      .select('version_id')
      .orderBy('version_id')
      .execute(),
  ).toEqual([{ version_id: 'v2' }, { version_id: 'v3' }])
})

test('publication after preview cannot increase the browser-authorized removal set', async () => {
  const preview = await previewRetention(db, 's1', 'u1', 1)
  expect(preview?.count).toBe(3)
  sqliteRef.beforeNextBatch = () => {
    sqlite.exec(
      `INSERT INTO versions (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, published_at) VALUES ('v5', 's1', 'html_page', 'published', '/index.html', 'key5', 10, 'hash', 'u1', '2026-09-05', '2026-09-05'); UPDATE shareables SET current_version_id = 'v5';`,
    )
  }
  expect(await saveRetention(db, 's1', 'u1', 1, preview!.snapshot)).toBeNull()
  expect(await previewRetention(db, 's1', 'u1', 1)).toMatchObject({
    stored: null,
    count: 4,
  })
  expect(
    await db.selectFrom('version_retention_tombstones').selectAll().execute(),
  ).toEqual([])
})

function managedHistory(field = 'created_by_publisher_client_id') {
  sqlite.exec(`INSERT INTO publisher_clients (id, workspace_id, user_id, name, created_at)
    VALUES ('client1', 'ws1', 'u1', 'Scheduled reports', '2026-09-01'),
      ('client2', 'ws1', 'u1', 'Earlier reports', '2026-09-01');
    UPDATE shareables SET ${field} = 'client1', retain_versions = 1;
    UPDATE versions SET created_by_publisher_client_id = 'client2' WHERE id = 'v2';
    UPDATE versions SET created_by_publisher_client_id = 'client1' WHERE id = 'v4';`)
}

test.each(['created_by_publisher_client_id', 'assigned_publisher_client_id'])(
  'managed retention counts only publisher versions through %s',
  async (field) => {
    managedHistory(field)
    expect((await previewRetention(db, 's1', 'u1', 2))!.count).toBe(0)
    expect((await previewRetention(db, 's1', 'u1', null))!.count).toBe(0)
    const preview = await previewRetention(db, 's1', 'u1', 1)
    expect(preview!.count).toBe(1)
    expect(JSON.parse(preview!.snapshot)).toMatchObject({
      versions: [
        ['v1', 1, 'published', '2026-09-01', null],
        ['v2', 2, 'published', '2026-09-02', 'client2'],
        ['v3', 3, 'published', '2026-09-03', null],
        ['v4', 4, 'published', '2026-09-04', 'client1'],
      ],
      references: ['v4'],
      eligible: ['v2'],
    })
    expect(await saveRetention(db, 's1', 'u1', 1, preview!.snapshot)).toEqual({
      retain_versions: 1,
      deleted_versions: 1,
    })
    const { loadArtifactVersionSummaries } =
      await import('./artifact/artifact-version-summary.server')
    expect(
      (
        await loadArtifactVersionSummaries(
          db,
          'u1',
          await db
            .selectFrom('shareables')
            .select(['id', 'artifact_kind', 'retain_versions'])
            .where('id', 'in', ['s1'])
            .execute(),
        )
      ).get('s1'),
    ).toEqual({
      retain_versions: 1,
      version_count: 3,
      total_size_bytes: 30,
    })
    expect(sqlite.prepare('SELECT id FROM versions ORDER BY id').all()).toEqual(
      ['v1', 'v3', 'v4'].map((id) => ({ id })),
    )
    expect(
      sqlite
        .prepare('SELECT version_id FROM version_retention_tombstones')
        .all(),
    ).toEqual([{ version_id: 'v2' }])
    expect(
      sqlite.prepare('SELECT storage_used_bytes FROM workspaces').get(),
    ).toEqual({ storage_used_bytes: 30 })
    expect(deleteObject.mock.calls.flat(2)).toEqual(['key2'])
  },
)

test.each(['v1', 'v2', 'v3', 'v4'])(
  'managed current %s consumes no extra publisher slot',
  async (current) => {
    managedHistory()
    sqlite.prepare('UPDATE shareables SET current_version_id = ?').run(current)
    expect(await pruneVersions(db, 's1')).toBe(current === 'v2' ? 0 : 1)
    expect(sqlite.prepare('SELECT id FROM versions ORDER BY id').all()).toEqual(
      (current === 'v2' ? ['v1', 'v2', 'v3', 'v4'] : ['v1', 'v3', 'v4']).map(
        (id) => ({ id }),
      ),
    )
  },
)

test('publisher attribution alone preserves unmanaged current-first selection', async () => {
  managedHistory()
  sqlite.exec(
    "UPDATE shareables SET created_by_publisher_client_id = NULL, current_version_id = 'v1'",
  )
  expect(await pruneVersions(db, 's1')).toBe(3)
  expect(sqlite.prepare('SELECT id FROM versions').all()).toEqual([
    { id: 'v1' },
  ])
})

test.each([
  "UPDATE shareables SET assigned_publisher_client_id = 'client2'",
  "UPDATE shareables SET created_by_publisher_client_id = 'client2'",
  "UPDATE versions SET created_by_publisher_client_id = 'client1' WHERE id = 'v2'",
  "UPDATE versions SET created_by_publisher_client_id = 'client2' WHERE id = 'v1'",
])(
  'attribution changes invalidate confirmation even with unchanged candidates: %s',
  async (change) => {
    managedHistory()
    const preview = await previewRetention(db, 's1', 'u1', 1)
    sqliteRef.beforeNextBatch = () => {
      sqlite.exec(change)
    }
    expect(await saveRetention(db, 's1', 'u1', 1, preview!.snapshot)).toBeNull()
    expect(sqlite.prepare('SELECT COUNT(*) AS n FROM versions').get()).toEqual({
      n: 4,
    })
  },
)

test.each(['management', 'version'])(
  'rechecks %s protection inside deletion batch',
  async (change) => {
    managedHistory()
    if (change === 'management')
      sqlite.exec('UPDATE shareables SET created_by_publisher_client_id = NULL')
    sqliteRef.beforeNextBatch = () => {
      sqlite.exec(
        change === 'management'
          ? "UPDATE shareables SET assigned_publisher_client_id = 'client1'"
          : "UPDATE versions SET created_by_publisher_client_id = NULL WHERE id = 'v2'",
      )
    }
    expect(await pruneVersions(db, 's1')).toBe(change === 'management' ? 1 : 0)
    expect(deleteObject.mock.calls.flat(2)).not.toContain('key1')
    expect(deleteObject.mock.calls.flat(2)).not.toContain('key3')
  },
)

test('managed drafts, unpublished rows and foreign current references remain', async () => {
  managedHistory()
  sqlite.exec(`INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, created_at, updated_at, container_id, current_version_id)
    VALUES ('s2', 'ws1', 'u1', 'Other', 'html_page', 'private', '2026-09-01', '2026-09-01', 'c1', 'v2');
    UPDATE versions SET created_by_publisher_client_id = 'client1', status = 'draft', published_at = NULL WHERE id = 'v3';`)
  expect(await pruneVersions(db, 's1')).toBe(0)
  sqlite.exec('UPDATE versions SET created_by_publisher_client_id = NULL')
  expect(await pruneVersions(db, 's1')).toBe(0)
})

test('managed history crosses publisher-guarded batches without releasing human or shared objects', async () => {
  managedHistory()
  sqlite.exec(`INSERT INTO cli_family_authorities (family_id, user_id, preset, workspace_id, publisher_client_id, status, created_at, updated_at) VALUES ('family1', 'u1', 'publisher', 'ws1', 'client1', 'active', '2026-09-01', '2026-09-01');
    INSERT INTO cli_refresh_credentials (id, user_id, token_hash, family_id, expires_at, created_at) VALUES ('credential1', 'u1', 'test-hash', 'family1', '2099-01-01', '2026-09-01');`)
  const insert =
    sqlite.prepare(`INSERT INTO versions (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_by_publisher_client_id, created_at, published_at)
    VALUES (?, 's1', 'html_page', 'published', '/index.html', ?, 10, 'hash', 'u1', ?, '2026-09-05', '2026-09-05')`)
  for (let n = 5; n <= 205; n++)
    insert.run(
      `v${n}`,
      n % 2 ? 'key1' : 'shared-publisher',
      n % 2 ? null : 'client1',
    )
  // v4 is outside the visible recent history page, but remains current.
  expect(await hasExtraProtectedCurrentVersion(db, 's1')).toBe(true)
  const file =
    sqlite.prepare(`INSERT INTO version_files (id, version_id, path, r2_key, size_bytes, sha256, mime_type, created_at)
    VALUES (?, ?, ?, ?, 10, 'hash', 'application/json', '2026-09-01')`)
  file.run('human-file', 'v1', '/human.json', 'human-shared-file')
  for (let n = 2; n < 204; n += 2) {
    file.run(`human-${n}`, `v${n}`, '/human.json', 'human-shared-file')
    file.run(`removed-${n}`, `v${n}`, '/removed.json', 'removed-shared-file')
  }
  sqlite.exec(
    "UPDATE shareables SET retain_versions = 1, current_version_id = 'v205'; UPDATE workspaces SET storage_used_bytes = 70",
  )
  expect(
    await pruneVersions(db, 's1', undefined, {
      userId: 'u1',
      authority: {
        kind: 'publisher',
        familyId: 'family1',
        workspaceId: 'ws1',
        publisherClientId: 'client1',
        publisherClientName: 'Scheduled reports',
      },
    }),
  ).toBe(101)
  const remaining = sqlite
    .prepare('SELECT id FROM versions ORDER BY number')
    .all()
  expect(remaining).toEqual(
    [
      'v1',
      'v3',
      ...Array.from({ length: 100 }, (_, i) => `v${5 + 2 * i}`),
      'v204',
      'v205',
    ].map((id) => ({ id })),
  )
  expect(
    sqlite
      .prepare('SELECT COUNT(*) AS n FROM version_retention_tombstones')
      .get(),
  ).toEqual({ n: 101 })
  expect(
    sqlite.prepare('SELECT storage_used_bytes FROM workspaces').get(),
  ).toEqual({ storage_used_bytes: 40 })
  expect(deleteObject.mock.calls.flat(2).sort()).toEqual([
    'key2',
    'key4',
    'removed-shared-file',
  ])
  expect(
    sqlite
      .prepare("SELECT r2_key FROM version_files WHERE version_id = 'v1'")
      .all(),
  ).toEqual([{ r2_key: 'human-shared-file' }])
})

test('managed N greater than one ignores human slots and unpublished publisher rows', async () => {
  managedHistory()
  sqlite.exec(`UPDATE shareables SET assigned_publisher_client_id = 'client2', retain_versions = 2;
    INSERT INTO versions (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_by_publisher_client_id, created_at, published_at)
      VALUES ('v5', 's1', 'html_page', 'published', '/index.html', 'key5', 10, 'hash', 'u1', 'client2', '2026-09-05', '2026-09-05'),
      ('v6', 's1', 'html_page', 'published', '/index.html', 'key6', 10, 'hash', 'u1', NULL, '2026-09-06', '2026-09-06'),
      ('v7', 's1', 'html_page', 'draft', '/index.html', 'key7', 10, 'hash', 'u1', 'client1', '2026-09-07', NULL),
      ('v8', 's1', 'html_page', 'published', '/index.html', 'key8', 10, 'hash', 'u1', 'client1', '2026-09-08', NULL);
    UPDATE shareables SET current_version_id = 'v6';
    UPDATE workspaces SET storage_used_bytes = 80;`)
  expect(await pruneVersions(db, 's1')).toBe(1)
  expect(sqlite.prepare('SELECT id FROM versions ORDER BY id').all()).toEqual(
    ['v1', 'v3', 'v4', 'v5', 'v6', 'v7', 'v8'].map((id) => ({ id })),
  )
  expect(
    sqlite.prepare('SELECT version_id FROM version_retention_tombstones').all(),
  ).toEqual([{ version_id: 'v2' }])
  expect(
    sqlite.prepare('SELECT storage_used_bytes FROM workspaces').get(),
  ).toEqual({ storage_used_bytes: 70 })
})

test.each(['protect-version', 'protect-current', 'remove-management'] as const)(
  'approved managed removal set cannot expand after accepted save: %s',
  async (change) => {
    managedHistory()
    const preview = await previewRetention(db, 's1', 'u1', 1)
    sqliteRef.afterNextBatch = () => {
      sqlite.exec(
        change === 'protect-version'
          ? "UPDATE versions SET created_by_publisher_client_id = NULL WHERE id = 'v2'"
          : change === 'protect-current'
            ? "UPDATE shareables SET current_version_id = 'v2'"
            : 'UPDATE shareables SET created_by_publisher_client_id = NULL',
      )
    }
    expect(await saveRetention(db, 's1', 'u1', 1, preview!.snapshot)).toEqual({
      retain_versions: 1,
      deleted_versions: change === 'remove-management' ? 1 : 0,
    })
    expect(sqlite.prepare('SELECT id FROM versions ORDER BY id').all()).toEqual(
      (change === 'remove-management'
        ? ['v1', 'v3', 'v4']
        : ['v1', 'v2', 'v3', 'v4']
      ).map((id) => ({ id })),
    )
    expect(
      sqlite.prepare('SELECT storage_used_bytes FROM workspaces').get(),
    ).toEqual({ storage_used_bytes: change === 'remove-management' ? 30 : 40 })
  },
)

test('new foreign current references invalidate a managed preview even if removals are unchanged', async () => {
  managedHistory()
  const preview = await previewRetention(db, 's1', 'u1', 1)
  sqliteRef.beforeNextBatch = () => {
    sqlite.exec(`INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, created_at, updated_at, container_id, current_version_id)
    VALUES ('s2', 'ws1', 'u1', 'Other', 'html_page', 'private', '2026-09-01', '2026-09-01', 'c1', 'v4')`)
  }
  expect(await saveRetention(db, 's1', 'u1', 1, preview!.snapshot)).toBeNull()
})

test('clearing managed retention preserves every version', async () => {
  managedHistory()
  expect(await saveRetention(db, 's1', 'u1', null)).toEqual({
    retain_versions: null,
    deleted_versions: 0,
  })
  expect(await pruneVersions(db, 's1')).toBe(0)
  expect(sqlite.prepare('SELECT id FROM versions ORDER BY id').all()).toEqual(
    ['v1', 'v2', 'v3', 'v4'].map((id) => ({ id })),
  )
  expect(
    sqlite.prepare('SELECT version_id FROM version_retention_tombstones').all(),
  ).toEqual([])
  expect(
    sqlite.prepare('SELECT storage_used_bytes FROM workspaces').get(),
  ).toEqual({ storage_used_bytes: 40 })
})

test.each(['v4', 'v1'])(
  'unmanaged confirmation only invalidates foreign references when removals change (%s)',
  async (currentId) => {
    const preview = await previewRetention(db, 's1', 'u1', 1)
    expect(preview!.count).toBe(3)
    sqliteRef.beforeNextBatch = () => {
      sqlite
        .prepare(`INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, created_at, updated_at, container_id, current_version_id)
      VALUES ('s2', 'ws1', 'u1', 'Other', 'html_page', 'private', '2026-09-01', '2026-09-01', 'c1', ?)`)
        .run(currentId)
    }
    const saved = await saveRetention(db, 's1', 'u1', 1, preview!.snapshot)
    if (currentId === 'v4') {
      expect(saved).toEqual({ retain_versions: 1, deleted_versions: 3 })
      expect(
        sqlite.prepare('SELECT id FROM versions ORDER BY id').all(),
      ).toEqual([{ id: 'v4' }])
      expect(
        sqlite
          .prepare('SELECT COUNT(*) AS count FROM version_retention_tombstones')
          .get(),
      ).toEqual({ count: 3 })
    } else {
      expect(saved).toBeNull()
      expect(
        sqlite
          .prepare("SELECT retain_versions FROM shareables WHERE id = 's1'")
          .get(),
      ).toEqual({ retain_versions: null })
      expect(
        sqlite.prepare('SELECT COUNT(*) AS count FROM versions').get(),
      ).toEqual({ count: 4 })
    }
  },
)

for (const kind of ['html_page', 'static_site'])
  test(`retention edit is reflected in ${kind} CLI totals and history`, async () => {
    sqlite.prepare('UPDATE shareables SET artifact_kind = ?').run(kind)
    sqlite.prepare('UPDATE versions SET artifact_kind = ?').run(kind)
    expect(await saveRetention(db, 's1', 'u1', 3)).toEqual({
      retain_versions: 3,
      deleted_versions: 1,
    })
    const { loadArtifactVersionSummaries } =
      await import('./artifact/artifact-version-summary.server')
    const { getArtifactVersions } =
      await import('./artifact/artifact-versions.server')
    const summary = (
      await loadArtifactVersionSummaries(
        db,
        'u1',
        await db
          .selectFrom('shareables')
          .select(['id', 'artifact_kind', 'retain_versions'])
          .where('id', 'in', ['s1'])
          .execute(),
      )
    ).get('s1')
    expect(summary).toEqual({
      retain_versions: 3,
      version_count: 3,
      total_size_bytes: 30,
    })
    const result = await getArtifactVersions(
      db,
      { id: 'u1', workspaceId: 'ws1' } as never,
      { id: 's1' },
    )
    if (result.kind !== 'ok') throw new Error('expected history')
    expect(result.data.versions.map((v) => v.version_id)).toEqual([
      'v4',
      'v3',
      'v2',
    ])
    expect(result.data.versions.map((v) => v.is_current)).toEqual([
      true,
      false,
      false,
    ])
    expect(result.data.total_size_bytes).toBe(30)
  })

test('snapshot preserves ordered duplicate managed references and empty arrays', async () => {
  managedHistory()
  sqlite.exec(`INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, created_at, updated_at, container_id, current_version_id)
    VALUES ('s2', 'ws1', 'u1', 'Other', 'html_page', 'private', '2026-09-01', '2026-09-01', 'c1', 'v4'),
      ('s3', 'ws1', 'u1', 'Earlier', 'html_page', 'private', '2026-09-01', '2026-09-01', 'c1', 'v1')`)
  const preview = await previewRetention(db, 's1', 'u1', 1)
  expect(JSON.parse(preview!.snapshot).references).toEqual(['v1', 'v4', 'v4'])
  sqlite.exec(
    'UPDATE shareables SET current_version_id = NULL; DELETE FROM versions',
  )
  const empty = await previewRetention(db, 's1', 'u1', 1)
  expect(JSON.parse(empty!.snapshot)).toMatchObject({
    versions: [],
    references: [],
    eligible: [],
  })
})

test('current badges and protected-current evidence follow restored scheduled current without changing human recency', async () => {
  managedHistory()
  sqlite.exec(
    "UPDATE shareables SET retain_versions = 1, current_version_id = 'v2'",
  )
  const row = await db
    .selectFrom('shareables')
    .select([currentVersionNumberSelect, latestPublishedAtSelect])
    .executeTakeFirstOrThrow()
  expect(row.badge_version_number).toBe(2)
  expect(row.latest_published_at).toBe('2026-09-03')
  expect(await hasExtraProtectedCurrentVersion(db, 's1')).toBe(true)
  sqlite.exec("UPDATE shareables SET current_version_id = 'v4'")
  expect(await hasExtraProtectedCurrentVersion(db, 's1')).toBe(false)
  sqlite.exec(
    "UPDATE shareables SET current_version_id = 'v2', retain_versions = 2",
  )
  expect(await hasExtraProtectedCurrentVersion(db, 's1')).toBe(false)
  sqlite.exec('UPDATE shareables SET retain_versions = NULL')
  expect(await hasExtraProtectedCurrentVersion(db, 's1')).toBe(false)
})
