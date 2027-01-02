import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { accessLogNamespace } from '~/test/access-log-namespace'
import { r2OnMemory } from '~/test/r2-on-memory'
import { fileAccessReader } from './access-log-search'
import { d1OnSqlite } from '~/test/d1-on-sqlite'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'

const runtime = vi.hoisted(() => ({
  env: {
    APP_ENV: 'development',
    DEV_FLAGS: '',
    DB: undefined as unknown,
    WORKSPACE_ACCESS_LOG: undefined as unknown,
  },
  pending: [] as Promise<unknown>[],
}))

vi.mock('cloudflare:workers', () => ({
  env: runtime.env,
  waitUntil: (promise: Promise<unknown>) => runtime.pending.push(promise),
}))

import { type AuditSource, runWithAuditSource } from '~/lib/audit-source.server'
import { runD1Batch } from '~/lib/d1-batch.server'
import { ensureActiveWorkspaceMembership } from '~/modules/access'
import {
  deleteShareable,
  editShareableSettings,
  saveProjectShareDefaults,
  updateProjectContainer,
} from '~/modules/organize'
import { createDb, type Db } from '~/services/db.server'
import { recordFileAccess, recordSignInAudit } from './access-log.server'

const AT = '2027-01-01T00:00:00.000Z'
const OWNER = {
  id: 'owner',
  email: 'owner@example.com',
  emailVerified: true,
  workspaceId: 'ws1',
  hd: 'example.com',
  name: 'Owner',
}
const WEB: AuditSource = { via: 'web', actorUserId: 'owner' }

let sqlite: DatabaseSync
let accessLog: ReturnType<typeof accessLogNamespace>
let db: Db

function history(...types: string[]) {
  return sqlite
    .prepare(
      `SELECT type, via, actor_user_id, actor_email, actor_name, client_id,
              subject_id, subject_name, subject_email, payload
       FROM activities
       WHERE type IN (${types.map(() => '?').join(', ')})
       ORDER BY rowid`,
    )
    .all(...types)
    .map((row) => ({
      ...row,
      payload: row.payload ? JSON.parse(String(row.payload)) : null,
    }))
}

beforeEach(() => {
  ;({ sqlite } = createMigratedInMemoryDb())
  sqlite.exec(`
    INSERT INTO workspaces (id, hd, name, created_at, link_sharing_enabled)
      VALUES ('ws1', 'example.com', 'Example', '${AT}', 1);
    INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id) VALUES
      ('owner', 'owner@example.com', 1, 'Owner', '${AT}', '${AT}', 'ws1'),
      ('mate', 'mate@example.com', 1, 'Mate', '${AT}', '${AT}', 'ws1');
    INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
      VALUES ('ws1', 'owner', 'owner', 'active', '${AT}', '${AT}');
    INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at) VALUES
      ('inbox', 'ws1', 'inbox', 'owner', 'owner', 'Inbox', '${AT}', '${AT}'),
      ('plans', 'ws1', 'project', NULL, 'owner', 'Plans', '${AT}', '${AT}');
    INSERT INTO shareables (id, workspace_id, owner_user_id, name, derived_title, artifact_kind, visibility, current_version_id, container_id, created_at, updated_at)
      VALUES ('file1', 'ws1', 'owner', 'index.html', 'Weekly report', 'html_page', 'private', 'v1', 'inbox', '${AT}', '${AT}');
    INSERT INTO versions (id, shareable_id, artifact_kind, entrypoint_path, r2_key, sha256, size_bytes, status, created_by_id, created_at, published_at)
      VALUES ('v1', 'file1', 'html_page', 'index.html', 'artifacts/file1/v1/index.html', 'hash', 1, 'published', 'owner', '${AT}', '${AT}');
  `)
  runtime.env.DB = d1OnSqlite(sqlite)
  accessLog = accessLogNamespace()
  runtime.env.WORKSPACE_ACCESS_LOG = accessLog
  runtime.env.DEV_FLAGS = 'business-audit-log'
  db = createDb()
})

afterEach(() => {
  vi.useRealTimers()
  sqlite.close()
})

test.each([
  ['retryable', 1],
  ['overloaded', 0],
])(
  'a view after one %s failure of its log is kept %i times',
  async (kind, kept) => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    const broken = vi.fn(() =>
      Promise.reject(
        Object.assign(new Error('reset'), { retryable: true, [kind]: true }),
      ),
    )
    const { getByName } = accessLog
    let calls = 0
    runtime.env.WORKSPACE_ACCESS_LOG = {
      getByName: (id: string) =>
        calls++ === 0 ? { record: broken } : getByName(id),
    }
    await runWithAuditSource(WEB, async () =>
      recordFileAccess('artifact.view', 'file1'),
    )
    await Promise.all(runtime.pending.splice(0))
    expect(broken).toHaveBeenCalledOnce()
    const { open } = await getByName('ws1').plan({
      person: '',
      file: null,
      type: null,
      low: 0,
      high: Number.MAX_SAFE_INTEGER,
      limit: 9,
    })
    expect(open).toHaveLength(kept)
    error.mockRestore()
  },
)

describe('changes', () => {
  test('a grant and its removal keep who, to whom, and how', async () => {
    await runWithAuditSource(WEB, () =>
      editShareableSettings(db, OWNER, 'file1', {
        addEmails: ['guest@other.example'],
      }),
    )
    await runWithAuditSource(
      {
        via: 'mcp',
        actorUserId: 'owner',
        client: { type: 'oauth_client', id: 'client-1' },
      },
      () =>
        editShareableSettings(db, OWNER, 'file1', {
          removeEmails: ['guest@other.example'],
        }),
    )
    const row = {
      actor_user_id: 'owner',
      actor_email: 'owner@example.com',
      actor_name: 'Owner',
      subject_id: 'file1',
      subject_name: 'Weekly report',
      subject_email: 'guest@other.example',
      payload: null,
    }
    expect(history('share.grant', 'share.revoke')).toEqual([
      { ...row, type: 'share.grant', via: 'web', client_id: null },
      { ...row, type: 'share.revoke', via: 'mcp', client_id: 'client-1' },
    ])
  })

  test('a batch that fails logs nothing and leaves no actor behind', async () => {
    await expect(
      runWithAuditSource(WEB, () =>
        runD1Batch(
          db,
          db.insertInto('shareable_grants').values({
            shareable_id: 'file1',
            granted_email: 'guest@other.example',
            granted_at: AT,
            granted_by: 'owner',
          }),
          db.insertInto('shareable_grants').values({
            shareable_id: 'missing',
            granted_email: 'guest@other.example',
            granted_at: AT,
            granted_by: 'owner',
          }),
        ),
      ),
    ).rejects.toThrow(/FOREIGN KEY/)
    expect(history('share.grant')).toEqual([])
    expect(sqlite.prepare('SELECT * FROM audit_context').all()).toEqual([])
  })

  test('deleting a file is one row, not one per grant it had', async () => {
    await runWithAuditSource(WEB, async () => {
      await editShareableSettings(db, OWNER, 'file1', {
        addEmails: ['a@other.example', 'b@other.example'],
      })
      await deleteShareable(db, OWNER, 'file1')
    })
    expect(
      history('share.revoke', 'artifact.delete', 'artifact.delete.personal'),
    ).toMatchObject([
      { type: 'artifact.delete.personal', subject_name: 'Weekly report' },
    ])
  })

  test('a move names both places', async () => {
    await runWithAuditSource(WEB, () =>
      editShareableSettings(db, OWNER, 'file1', {
        destination: { type: 'project', projectId: 'plans' },
      }),
    )
    expect(history('artifact.move')).toMatchObject([
      {
        actor_email: 'owner@example.com',
        payload: { from_project_name: null, to_project_name: 'Plans' },
      },
    ])
  })

  test('a link expiry change is logged only while the link stays shared', async () => {
    const edit = (payload: Parameters<typeof editShareableSettings>[3]) =>
      runWithAuditSource(WEB, () =>
        editShareableSettings(db, OWNER, 'file1', payload),
      )
    const soon = new Date(Date.now() + 5 * 86_400_000).toISOString()
    expect(await edit({ visibility: 'link' })).toMatchObject({ kind: 'ok' })
    expect(history('link.expiry.change')).toEqual([])
    expect(
      await edit({ visibility: 'link', linkExpiresAt: soon }),
    ).toMatchObject({ kind: 'ok' })
    expect(history('link.expiry.change')).toMatchObject([
      { via: 'web', payload: { to: soon } },
    ])
    await edit({ visibility: 'private' })
    expect(history('link.expiry.change')).toHaveLength(1)
    expect(history('visibility_changed')).toMatchObject([
      { via: 'web', subject_name: 'Weekly report' },
      { via: 'web', payload: { from: 'link', to: 'private' } },
    ])
  })

  test('project members and who can see the project', async () => {
    await runWithAuditSource(WEB, async () => {
      const save = (payload: Parameters<typeof saveProjectShareDefaults>[4]) =>
        saveProjectShareDefaults(db, 'ws1', 'plans', OWNER, payload)
      await save({
        addEntries: [{ email: 'mate@example.com', role: 'viewer' }],
      })
      await save({
        roleChanges: [{ email: 'mate@example.com', role: 'manager' }],
      })
      await save({ removeEmails: ['mate@example.com'] })
      const rename = { name: 'Plans 2027', description: null }
      await updateProjectContainer(db, 'ws1', 'plans', {
        ...rename,
        baseVisibility: 'workspace',
      })
      await updateProjectContainer(db, 'ws1', 'plans', {
        ...rename,
        baseVisibility: 'private',
      })
    })
    expect(
      history(
        'project.member.add',
        'project.member.role_change',
        'project.member.remove',
        'project.audience.change',
      ),
    ).toMatchObject([
      {
        type: 'project.member.add',
        actor_email: 'owner@example.com',
        subject_name: 'Plans',
        subject_email: 'mate@example.com',
        payload: { to_role: 'viewer' },
      },
      {
        type: 'project.member.role_change',
        payload: { from_role: 'viewer', to_role: 'manager' },
      },
      { type: 'project.member.remove', payload: { from_role: 'manager' } },
      {
        type: 'project.audience.change',
        subject_name: 'Plans 2027',
        payload: { from: 'workspace', to: 'private' },
      },
    ])
  })

  test('a person who signs in with the company domain adds themselves', async () => {
    await runWithAuditSource({ via: 'web', actorUserId: null }, () =>
      ensureActiveWorkspaceMembership(db, 'mate', 'ws1', AT),
    )
    expect(history('member.add')).toMatchObject([
      {
        via: 'web',
        actor_email: 'mate@example.com',
        subject_email: 'mate@example.com',
      },
    ])
  })

  test('only a person joins: a bot has its own row, and an admin restores', async () => {
    sqlite.exec(`
      INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id, kind)
        VALUES ('bot1', 'bot1@bots.example', 1, 'Bot', '${AT}', '${AT}', 'ws1', 'bot');
      INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at) VALUES
        ('ws1', 'bot1', 'member', 'active', '${AT}', '${AT}'),
        ('ws1', 'mate', 'member', 'removed', '${AT}', '${AT}');
      UPDATE workspace_members SET status = 'active' WHERE user_id = 'mate';
    `)
    expect(history('member.add')).toEqual([])
  })

  test('deleting an account does not read as revoking the shares of its files', async () => {
    await runWithAuditSource(WEB, () =>
      editShareableSettings(db, OWNER, 'file1', {
        addEmails: ['guest@other.example'],
      }),
    )
    sqlite.exec("DELETE FROM users WHERE id = 'owner'")
    expect(history('share.grant', 'share.revoke')).toMatchObject([
      { type: 'share.grant' },
    ])
  })

  test('rows keep the names of the time after the person and file change', async () => {
    await runWithAuditSource(WEB, () =>
      editShareableSettings(db, OWNER, 'file1', {
        addEmails: ['guest@other.example'],
      }),
    )
    sqlite.exec(`
      UPDATE shareables SET title_override = 'Renamed' WHERE id = 'file1';
      DELETE FROM shareables WHERE id = 'file1';
      DELETE FROM artifact_containers;
      DELETE FROM users WHERE id = 'owner';
    `)
    expect(history('share.grant')).toMatchObject([
      { actor_email: 'owner@example.com', subject_name: 'Weekly report' },
    ])
  })
})

describe('file access', () => {
  async function access(
    source: AuditSource,
    type: Parameters<typeof recordFileAccess>[0] = 'artifact.view',
  ) {
    runWithAuditSource(source, () => recordFileAccess(type, 'file1'))
    await Promise.all(runtime.pending.splice(0))
  }

  const accesses = () =>
    fileAccessReader(accessLog.getByName('ws1'), r2OnMemory(), {
      from: null,
      until: null,
      person: '',
      file: null,
      type: null,
    })({ before: null, limit: 50 })

  test('goes to the log of the workspace, with the names of the time', async () => {
    sqlite.exec(
      `INSERT INTO oauthClient (id, clientId, name, redirectUris) VALUES ('c1', 'client-1', 'Assistant', '[]')`,
    )
    await access({
      via: 'mcp',
      actorUserId: 'mate',
      client: { type: 'oauth_client', id: 'client-1' },
    })
    await access({ via: 'web', actorUserId: null }, 'artifact.download')
    expect(await accesses()).toMatchObject([
      { type: 'artifact.download', via: 'web', actor_email: null },
      {
        type: 'artifact.view',
        via: 'mcp',
        client_name: 'Assistant',
        actor_email: 'mate@example.com',
        target_id: 'file1',
        subject_name: 'Weekly report',
      },
    ])
    expect(sqlite.prepare('SELECT * FROM activities').all()).toEqual([])
  })

  test('a workspace without the full audit log records no access or sign-in', async () => {
    runtime.env.DEV_FLAGS = ''
    await access(WEB)
    await recordSignInAudit(db, {
      kind: 'sign_in',
      userId: 'owner',
      method: 'google',
      reason: null,
      at: AT,
    })
    expect(await accesses()).toEqual([])
    expect(history('auth.sign_in')).toEqual([])
  })
})

test('a failed sign-in names the account but nobody as the actor', async () => {
  const event = { userId: 'owner', method: 'email', at: AT }
  await recordSignInAudit(db, { ...event, kind: 'sign_in', reason: null })
  await recordSignInAudit(db, {
    ...event,
    kind: 'sign_in_failed',
    reason: 'INVALID_OTP',
  })
  expect(history('auth.sign_in', 'auth.sign_in_failed')).toMatchObject([
    {
      type: 'auth.sign_in',
      actor_email: 'owner@example.com',
      payload: { method: 'email' },
    },
    {
      type: 'auth.sign_in_failed',
      actor_user_id: null,
      actor_email: null,
      subject_email: 'owner@example.com',
      payload: { method: 'email', reason: 'INVALID_OTP' },
    },
  ])
})
