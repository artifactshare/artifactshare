import { DatabaseSync } from 'node:sqlite'
import { beforeAll, describe, expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ env: { BUCKET: {} } }))
vi.mock('~/services/storage.server', () => ({
  putArtifact: vi.fn().mockResolvedValue(undefined),
  deleteArtifact: vi.fn().mockResolvedValue(undefined),
  deleteArtifactsByPrefix: vi.fn().mockResolvedValue(undefined),
  deleteArtifacts: vi.fn().mockResolvedValue(undefined),
}))
import { createDb } from '~/services/db.server'
import { adoptPublisherArtifact } from '~/services/publisher-adoption.server'
import { saveRetention } from '~/services/retention-settings.server'
import {
  beginStaticSiteBundleUploadSession,
  beginStaticSiteBundleVersionUploadSession,
} from '~/services/static-site/static-site-upload-session.server'
import {
  allowPublisherDestination,
  deleteShareable,
  listPublisherDestinations,
  removePublisherDestination,
  setPublisherArtifactDestination,
} from '~/modules/organize'
import { publisherArtifactSql } from './publisher'
import { d1OnSqlite } from '~/test/d1-on-sqlite'
import {
  applyMigrations,
  createMigratedInMemoryDb,
} from '~/test/sqlite-fixture'

let database: D1Database
beforeAll(() => {
  const sqlite = new DatabaseSync(':memory:')
  // These inserts carry users.google_sub, which the migrations keep NOT NULL
  // and schema.sql does not declare.
  applyMigrations(sqlite)
  database = d1OnSqlite(sqlite)
})

test('enforces publisher provenance, current ownership and revocation at the write boundary', async () => {
  await database.batch([
    database.prepare(
      "INSERT INTO workspaces (id, name, created_at) VALUES ('publisher-ws', 'Workspace', '2026-01-01')",
    ),
    database.prepare(
      "INSERT INTO users (id, google_sub, email, workspace_id, created_at, updated_at) VALUES ('publisher-owner', 'sub-publisher-owner', 'publisher-owner@example.test', 'publisher-ws', '2026-01-01', '2026-01-01'), ('publisher-colleague', 'sub-publisher-colleague', 'publisher-colleague@example.test', 'publisher-ws', '2026-01-01', '2026-01-01')",
    ),
    database.prepare(
      "INSERT INTO publisher_clients (id, user_id, workspace_id, name, created_at) VALUES ('publisher-client', 'publisher-owner', 'publisher-ws', 'Reports', '2026-01-01')",
    ),
    database.prepare(
      "INSERT INTO cli_family_authorities (family_id, user_id, preset, workspace_id, publisher_client_id, status, created_at, updated_at) VALUES ('publisher-family', 'publisher-owner', 'publisher', 'publisher-ws', 'publisher-client', 'active', '2026-01-01', '2026-01-01')",
    ),
    database.prepare(
      "INSERT INTO cli_refresh_credentials (id, user_id, token_hash, family_id, expires_at, created_at) VALUES ('publisher-refresh', 'publisher-owner', 'publisher-hash', 'publisher-family', '2099-01-01', '2026-01-01')",
    ),
    database.prepare(
      "INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, name, created_at, updated_at) VALUES ('publisher-home', 'publisher-ws', 'inbox', 'publisher-owner', 'Home', '2026-01-01', '2026-01-01')",
    ),
    database.prepare(
      "INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, container_id, created_by_publisher_client_id, created_at, updated_at) VALUES ('abc123def4', 'publisher-ws', 'publisher-owner', 'Report', 'html_page', 'private', 'publisher-home', 'publisher-client', '2026-01-01', '2026-01-01')",
    ),
  ])
  const db = createDb(database)
  try {
    const authority = {
      kind: 'publisher' as const,
      familyId: 'publisher-family',
      workspaceId: 'publisher-ws',
      publisherClientId: 'publisher-client',
      publisherClientName: 'Reports',
    }
    const write = () =>
      db
        .updateTable('shareables')
        .set({ derived_title: 'Updated' })
        .where('id', '=', 'abc123def4')
        .where(publisherArtifactSql('publisher-owner', authority))
        .returning('id')
        .execute()
    // D1 change metadata also counts work recorded by SQLite triggers.
    expect(await write()).toEqual([{ id: 'abc123def4' }])
    await database
      .prepare(
        "UPDATE shareables SET visibility = 'workspace', derived_title = 'Human title' WHERE id = 'abc123def4'",
      )
      .run()
    expect(await write()).toEqual([{ id: 'abc123def4' }])
    await database
      .prepare(
        "UPDATE cli_family_authorities SET status = 'revoked' WHERE family_id = 'publisher-family'",
      )
      .run()
    expect(await write()).toEqual([])
    await database
      .prepare(
        "UPDATE cli_family_authorities SET status = 'active' WHERE family_id = 'publisher-family'",
      )
      .run()
    await database
      .prepare(
        "UPDATE shareables SET owner_user_id = 'publisher-colleague' WHERE id = 'abc123def4'",
      )
      .run()
    expect(await write()).toEqual([])
    await database
      .prepare(
        "UPDATE shareables SET owner_user_id = 'publisher-owner' WHERE id = 'abc123def4'",
      )
      .run()
    expect(await write()).toEqual([{ id: 'abc123def4' }])
    await database
      .prepare(
        "UPDATE shareables SET created_by_publisher_client_id = NULL WHERE id = 'abc123def4'",
      )
      .run()
    expect(await write()).toEqual([])
    expect(
      (await database.prepare('PRAGMA foreign_key_check').all()).results,
    ).toEqual([])
  } finally {
    await db.destroy()
  }
})

test('publisher bundle, assignment, guarded retention and delete batches', async () => {
  await database.batch([
    database.prepare(
      "INSERT INTO workspaces (id, name, created_at) VALUES ('workspace1', 'Workspace', '2026-01-01')",
    ),
    database.prepare(
      "INSERT INTO users (id, google_sub, email, workspace_id, created_at, updated_at) VALUES ('owner1', 'sub-owner1', 'owner@example.test', 'workspace1', '2026-01-01', '2026-01-01')",
    ),
    database.prepare(
      "INSERT INTO publisher_clients (id, user_id, workspace_id, name, created_at) VALUES ('client1', 'owner1', 'workspace1', 'Reports', '2026-01-01'), ('client2', 'owner1', 'workspace1', 'Other', '2026-01-01')",
    ),
    database.prepare(
      "INSERT INTO cli_family_authorities (family_id, user_id, preset, workspace_id, publisher_client_id, status, created_at, updated_at) VALUES ('family1', 'owner1', 'publisher', 'workspace1', 'client1', 'active', '2026-01-01', '2026-01-01')",
    ),
    database.prepare(
      "INSERT INTO cli_refresh_credentials (id, user_id, token_hash, family_id, expires_at, created_at) VALUES ('credential1', 'owner1', 'hash1', 'family1', '2099-01-01', '2026-01-01')",
    ),
  ])
  let beforeBatch: (() => Promise<void>) | null = null
  const guarded = new Proxy(database, {
    get(target, property) {
      if (property === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          const run = beforeBatch
          beforeBatch = null
          if (run) await run()
          return target.batch(statements)
        }
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  const db = createDb(guarded)
  const user = {
    id: 'owner1',
    workspaceId: 'workspace1',
    email: 'owner@example.test',
    emailVerified: true,
  }
  const authority = {
    kind: 'publisher' as const,
    familyId: 'family1',
    workspaceId: 'workspace1',
    publisherClientId: 'client1',
    publisherClientName: 'Reports',
  }
  try {
    const create = await beginStaticSiteBundleUploadSession(
      db,
      user,
      null,
      null,
      { createdVia: 'web', authority },
    )
    if (create.kind !== 'ok') throw new Error(create.kind)
    await create.session.addFile(
      new File(['<h1>Site</h1>'], 'index.html', { type: 'text/html' }),
    )
    await create.session.addFile(
      new File(['a{}'], 'keep.css', { type: 'text/css' }),
    )
    const result = await create.session.commit('private')
    if (result.kind !== 'ok') throw new Error(result.kind)
    const id = result.id
    await db
      .updateTable('shareables')
      .set({ updated_at: '2026-01-01' })
      .where('id', '=', id)
      .execute()
    const version = await beginStaticSiteBundleVersionUploadSession(
      db,
      user,
      id,
      null,
      { authority, baseVersionId: result.versionId },
    )
    if (version.kind !== 'ok') throw new Error(version.kind)
    await version.session.addFile(
      new File(['<h1>Updated</h1>'], 'index.html', { type: 'text/html' }),
    )
    expect((await version.session.commitVersion()).kind).toBe('ok')
    expect(
      await db
        .selectFrom('shareables')
        .select(['activity_at', 'updated_at'])
        .where('id', '=', id)
        .executeTakeFirstOrThrow(),
    ).toMatchObject({
      activity_at: '2026-01-01',
      updated_at: expect.not.stringMatching(/^2026-01-01$/),
    })
    expect(
      await db
        .selectFrom('activities')
        .selectAll()
        .where('shareable_id', '=', id)
        .where('type', '=', 'version_published')
        .execute(),
    ).toEqual([])
    await db
      .updateTable('shareables')
      .set({ name: 'Renamed', updated_at: '2026-06-01' })
      .where('id', '=', id)
      .execute()
    expect(
      await db
        .selectFrom('shareables')
        .select('activity_at')
        .where('id', '=', id)
        .executeTakeFirstOrThrow(),
    ).toEqual({ activity_at: '2026-06-01' })

    const inherited = await db
      .selectFrom('version_files')
      .selectAll()
      .where('version_id', '=', version.session.versionId)
      .where('path', '=', '/keep.css')
      .executeTakeFirstOrThrow()
    expect(inherited.r2_key).toContain(result.versionId)
    expect(
      await saveRetention(db, id, user.id, 1, undefined, authority),
    ).toEqual({ retain_versions: 1, deleted_versions: 1 })
    expect(
      await db
        .selectFrom('version_files')
        .select('r2_key')
        .where('r2_key', '=', inherited.r2_key)
        .execute(),
    ).toHaveLength(1)
    const adopt = () =>
      adoptPublisherArtifact(
        db,
        user,
        { kind: 'unrestricted' },
        false,
        id,
        'client2',
      )
    expect(await adopt()).toEqual({ kind: 'ok' })
    expect(await adopt()).toEqual({ kind: 'ok' })
    expect(
      await db
        .selectFrom('activities')
        .select('id')
        .where('type', '=', 'artifact.publisher_adopted')
        .execute(),
    ).toHaveLength(2)
    expect(
      await saveRetention(db, id, user.id, null, undefined, authority),
    ).toBeNull()
    expect(
      await deleteShareable(db, user, id, { publisherAuthority: authority }),
    ).toEqual({ kind: 'not-found' })
    expect(
      await adoptPublisherArtifact(db, user, null, true, id, 'client1'),
    ).toEqual({ kind: 'ok' })
    const versionsBefore = await db
      .selectFrom('versions')
      .selectAll()
      .where('shareable_id', '=', id)
      .execute()
    const stage = await beginStaticSiteBundleVersionUploadSession(
      db,
      user,
      id,
      null,
      { authority, baseVersionId: version.session.versionId },
    )
    if (stage.kind !== 'ok') throw new Error(stage.kind)
    await stage.session.addFile(
      new File(['denied'], 'index.html', { type: 'text/html' }),
    )
    beforeBatch = async () => {
      await database
        .prepare(
          'UPDATE shareables SET assigned_publisher_client_id = ? WHERE id = ?',
        )
        .bind('client2', id)
        .run()
    }
    expect((await stage.session.commitVersion()).kind).toBe('not-found')
    expect(
      await db
        .selectFrom('versions')
        .selectAll()
        .where('shareable_id', '=', id)
        .execute(),
    ).toEqual(versionsBefore)
    expect(
      await db
        .selectFrom('version_files')
        .selectAll()
        .where('version_id', '=', stage.session.versionId)
        .execute(),
    ).toEqual([])
    await adoptPublisherArtifact(db, user, null, true, id, 'client1')
    beforeBatch = async () => {
      await database
        .prepare(
          "UPDATE cli_family_authorities SET status = 'revoked' WHERE family_id = 'family1'",
        )
        .run()
    }
    expect(
      await saveRetention(db, id, user.id, null, undefined, authority),
    ).toBeNull()
    await database
      .prepare(
        "UPDATE cli_family_authorities SET status = 'active' WHERE family_id = 'family1'",
      )
      .run()
    beforeBatch = async () => {
      await database
        .prepare(
          "UPDATE cli_refresh_credentials SET revoked_at = '2026-01-01' WHERE id = 'credential1'",
        )
        .run()
    }
    expect(
      await deleteShareable(db, user, id, { publisherAuthority: authority }),
    ).toEqual({ kind: 'not-found' })
    await database
      .prepare(
        "UPDATE cli_refresh_credentials SET revoked_at = NULL WHERE id = 'credential1'",
      )
      .run()
    expect(
      await deleteShareable(db, user, id, { publisherAuthority: authority }),
    ).toEqual({ kind: 'ok' })
    expect(
      await db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .where('id', '=', 'workspace1')
        .executeTakeFirst(),
    ).toEqual({ storage_used_bytes: 0 })
    expect(
      (await database.prepare('PRAGMA foreign_key_check').all()).results,
    ).toEqual([])
  } finally {
    await db.destroy()
  }
})

describe('the projects an app may share with', () => {
  const TS = '2026-01-01T00:00:00.000Z'
  const user = {
    id: 'u1',
    email: 'u1@example.test',
    emailVerified: true,
    workspaceId: 'ws1',
  }
  const authority = {
    kind: 'publisher' as const,
    familyId: 'family',
    workspaceId: 'ws1',
    publisherClientId: 'app',
    publisherClientName: 'Recorder',
  }

  function setUp() {
    const { sqlite } = createMigratedInMemoryDb()
    sqlite.exec(`
      INSERT INTO workspaces (id, name, created_at) VALUES ('ws1', 'One', '${TS}');
      INSERT INTO users (id, email, workspace_id, created_at, updated_at) VALUES
        ('u1', 'u1@example.test', 'ws1', '${TS}', '${TS}'),
        ('u2', 'u2@example.test', 'ws1', '${TS}', '${TS}');
      INSERT INTO publisher_clients (id, user_id, workspace_id, name, created_at) VALUES
        ('app', 'u1', 'ws1', 'Recorder', '${TS}'), ('other-app', 'u1', 'ws1', 'Other', '${TS}');
      INSERT INTO cli_family_authorities (family_id, user_id, preset, workspace_id, publisher_client_id, status, created_at, updated_at)
        VALUES ('family', 'u1', 'publisher', 'ws1', 'app', 'active', '${TS}', '${TS}');
      INSERT INTO cli_refresh_credentials (id, user_id, token_hash, family_id, expires_at, created_at)
        VALUES ('refresh', 'u1', 'hash', 'family', '2099-01-01', '${TS}');
      INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, base_visibility, created_at, updated_at) VALUES
        ('home', 'ws1', 'inbox', 'u1', 'u1', 'Home', 'workspace', '${TS}', '${TS}'),
        ('weekly', 'ws1', 'project', NULL, 'u1', 'Weekly', 'private', '${TS}', '${TS}'),
        ('sales', 'ws1', 'project', NULL, 'u1', 'Sales', 'private', '${TS}', '${TS}'),
        ('hidden', 'ws1', 'project', NULL, 'u2', 'Hidden', 'private', '${TS}', '${TS}');
      INSERT INTO container_slack_channels (container_id, webhook_url, channel_id, channel_name, slack_team_id, slack_team_name, created_at, updated_at)
        VALUES ('weekly', 'https://hooks.example.test/x', 'C1', '#weekly', 'T1', 'Team', '${TS}', '${TS}');
      INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, container_id, created_by_publisher_client_id, created_at, updated_at) VALUES
        ('mine', 'ws1', 'u1', 'Minutes', 'html_page', 'private', 'home', 'app', '${TS}', '${TS}'),
        ('by-hand', 'ws1', 'u1', 'By hand', 'html_page', 'private', 'home', NULL, '${TS}', '${TS}'),
        ('by-other', 'ws1', 'u1', 'By other', 'html_page', 'private', 'home', 'other-app', '${TS}', '${TS}');
    `)
    const db = createDb(d1OnSqlite(sqlite))
    const place = (id: string) =>
      sqlite
        .prepare('SELECT container_id, visibility FROM shareables WHERE id = ?')
        .get(id)
    const queued = () =>
      sqlite
        .prepare(
          'SELECT container_id, shareable_id FROM slack_notification_outbox',
        )
        .all()
    const share = (id: string, project: string | null, slackNotify = true) =>
      setPublisherArtifactDestination(db, user, authority, id, project, {
        slackNotify,
      })
    const allow = (project: string) =>
      allowPublisherDestination(db, user, 'app', project)
    return { sqlite, db, place, queued, share, allow }
  }

  test('shares only with a project the person allowed, and takes it back', async () => {
    const { db, place, queued, share, allow, sqlite } = setUp()
    expect(await share('mine', 'weekly')).toEqual({
      kind: 'invalid-destination',
    })
    expect(place('mine')).toEqual({
      container_id: 'home',
      visibility: 'private',
    })

    expect(await allow('weekly')).toBe(true)
    expect(await listPublisherDestinations(db, user, 'app')).toEqual([
      {
        projectId: 'weekly',
        name: 'Weekly',
        baseVisibility: 'private',
        hasGuests: false,
        slackChannel: 'weekly',
        canPost: true,
      },
    ])
    expect(await share('mine', 'weekly')).toEqual({
      kind: 'ok',
      projectId: 'weekly',
      visibility: 'project',
    })
    expect(place('mine')).toEqual({
      container_id: 'weekly',
      visibility: 'project',
    })
    expect(queued()).toEqual([{ container_id: 'weekly', shareable_id: 'mine' }])
    expect(await share('mine', null)).toEqual({
      kind: 'ok',
      projectId: null,
      visibility: 'private',
    })
    expect(place('mine')).toEqual({
      container_id: 'home',
      visibility: 'private',
    })
    expect(
      sqlite
        .prepare(
          "SELECT payload FROM activities WHERE type = 'visibility_changed' ORDER BY rowid",
        )
        .all(),
    ).toEqual([
      { payload: '{"from":"private","to":"project"}' },
      { payload: '{"from":"project","to":"private"}' },
    ])
  })

  test('tells when a project has members outside the workspace', async () => {
    const { db, sqlite, allow } = setUp()
    sqlite.exec(`
      UPDATE workspaces SET hd = 'example.test' WHERE id = 'ws1';
      INSERT INTO project_share_defaults (project_container_id, email, created_at, updated_at) VALUES
        ('weekly', 'guest@example.org', '${TS}', '${TS}'), ('sales', 'u2@example.test', '${TS}', '${TS}');
    `)
    await allow('weekly')
    await allow('sales')
    expect(await listPublisherDestinations(db, user, 'app')).toMatchObject([
      { projectId: 'sales', hasGuests: false },
      { projectId: 'weekly', hasGuests: true },
    ])
  })

  test('skips the Slack post when asked', async () => {
    const { queued, share, allow } = setUp()
    await allow('weekly')
    expect(await share('mine', 'weekly', false)).toMatchObject({ kind: 'ok' })
    expect(queued()).toEqual([])
  })

  test.each(['by-hand', 'by-other', 'missing'])(
    'does not reach %s, a file the app did not make',
    async (id) => {
      const { place, share, allow } = setUp()
      await allow('weekly')
      const before = place(id)
      expect(await share(id, 'weekly')).toEqual({ kind: 'not-found' })
      expect(place(id)).toEqual(before)
    },
  )

  test.each([
    ["visibility = 'workspace'", 'opened to the workspace'],
    ["visibility = 'project', container_id = 'sales'", 'shared elsewhere'],
    ["container_id = 'sales'", 'filed privately in another project'],
  ])('leaves a file alone after a person set %s', async (change) => {
    const { sqlite, place, share, allow } = setUp()
    await allow('weekly')
    sqlite.exec(`UPDATE shareables SET ${change} WHERE id = 'mine'`)
    const before = place('mine')
    expect(await share('mine', 'weekly')).toEqual({ kind: 'shared-elsewhere' })
    expect(await share('mine', null)).toEqual({ kind: 'shared-elsewhere' })
    expect(place('mine')).toEqual(before)
  })

  test('cannot be given a project the person cannot post to', async () => {
    const { db, allow } = setUp()
    expect(await allow('hidden')).toBe(false)
    expect(
      await allowPublisherDestination(
        db,
        { id: 'u2', workspaceId: 'ws1' },
        'app',
        'hidden',
      ),
    ).toBe(false)
    expect(await listPublisherDestinations(db, user, 'app')).toEqual([])
  })

  test('stops when the project is archived or the permission is removed', async () => {
    const { db, sqlite, place, share, allow } = setUp()
    await allow('weekly')
    sqlite.exec(
      `UPDATE artifact_containers SET archived_at = '${TS}' WHERE id = 'weekly'`,
    )
    expect(await listPublisherDestinations(db, user, 'app')).toMatchObject([
      { projectId: 'weekly', canPost: false },
    ])
    expect(await share('mine', 'weekly')).toEqual({
      kind: 'invalid-destination',
    })
    sqlite.exec(
      "UPDATE artifact_containers SET archived_at = NULL WHERE id = 'weekly'",
    )
    await share('mine', 'weekly')
    await removePublisherDestination(db, user, 'app', 'weekly')
    expect(await share('mine', null)).toEqual({ kind: 'shared-elsewhere' })
    expect(place('mine')).toEqual({
      container_id: 'weekly',
      visibility: 'project',
    })
  })

  test('are the same for every sign-in of an installed app', async () => {
    const { db, sqlite, share, allow } = setUp()
    sqlite.exec(`
      UPDATE publisher_clients SET app_id = 'meetings' WHERE id = 'app';
      INSERT INTO publisher_clients (id, user_id, workspace_id, name, app_id, created_at)
        SELECT 'other-pc', user_id, workspace_id, 'Other PC', 'meetings', created_at
        FROM publisher_clients WHERE id = 'app';
    `)
    await allowPublisherDestination(db, user, 'other-pc', 'weekly')
    await allow('weekly')
    expect(await listPublisherDestinations(db, user, 'app')).toMatchObject([
      { projectId: 'weekly' },
    ])
    expect(await share('mine', 'weekly')).toMatchObject({ kind: 'ok' })
    await removePublisherDestination(db, user, 'app', 'weekly')
    expect(await listPublisherDestinations(db, user, 'other-pc')).toEqual([])
  })
})
