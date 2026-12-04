import type { DatabaseSync } from 'node:sqlite'
import type { Compilable, Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { seedUser, seedWorkspace } from '~/test/db-seed-fixture'
import {
  createD1MockFromSqliteRef,
  createMigratedInMemoryDb,
} from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'
import { BOT_TOKEN_PREFIX, BOT_EMAIL_DOMAIN } from '~/lib/bot-account'
import {
  createProjectBot,
  createWorkspaceBot,
  listProjectBots,
  listWorkspaceBots,
  reissueWorkspaceBotCredential,
  stopWorkspaceBot,
} from './bot-members.server'
import { deleteProjectContainer } from '../project/project-lifecycle.server'

const sqliteRef = vi.hoisted(() => ({
  current: null as DatabaseSync | null,
}))
const d1BatchHook = vi.hoisted(() => ({
  callback: null as null | (() => void),
}))

vi.mock('~/lib/d1-batch.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/lib/d1-batch.server')>()
  return {
    ...actual,
    runD1Batch: async (
      database: Kysely<DB>,
      ...queries: Compilable<unknown>[]
    ) => {
      d1BatchHook.callback?.()
      return actual.runD1Batch(database, ...queries)
    },
  }
})

vi.mock('cloudflare:workers', () => ({
  env: { DB: createD1MockFromSqliteRef(sqliteRef) },
  waitUntil: () => {},
}))

import { createRequestHandler, UNSAFE_decodeViaTurboStream } from 'react-router'
import { createRequestContext } from '~/lib/error-diagnostics.server'
import { userContext } from '~/middleware/context'
import * as serverEntry from '~/entry.server'
import { action as botsAction } from '~/routes/_protected/settings/_content/bots'
import { settingsAdminMiddleware } from '~/routes/_protected/settings/+lib/settings-admin.server'
import { action as projectBotsAction } from '~/routes/_protected/projects.$id.bots'

const ADMIN = {
  id: 'admin1',
  workspaceId: 'ws1',
  email: 'admin1@example.com',
  emailVerified: true,
}

let sqlite: DatabaseSync
let db: Kysely<DB>

function seedAdmin(id = 'admin1', role = 'owner') {
  seedUser(sqlite, id)
  sqlite
    .prepare(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
       VALUES ('ws1', ?, ?, 'active', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    .run(id, role)
}

function seedProject(
  id: string,
  {
    visibility = 'workspace',
    archived = false,
    workspaceId = 'ws1',
  }: {
    visibility?: 'workspace' | 'private'
    archived?: boolean
    workspaceId?: string
  } = {},
) {
  sqlite
    .prepare(
      `INSERT INTO artifact_containers (
         id, workspace_id, kind, owner_user_id, created_by_id, name,
         archived_at, created_at, updated_at, base_visibility
       ) VALUES (?, ?, 'project', NULL, 'admin1', ?, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', ?)`,
    )
    .run(
      id,
      workspaceId,
      `Project ${id}`,
      archived ? '2026-02-01T00:00:00.000Z' : null,
      visibility,
    )
}

function auditRows(action: string) {
  return sqlite
    .prepare(
      `SELECT action, subject_id, detail FROM audit_events WHERE action = ? ORDER BY created_at`,
    )
    .all(action) as Array<{
    action: string
    subject_id: string
    detail: string
  }>
}

beforeEach(() => {
  d1BatchHook.callback = null
  const created = createMigratedInMemoryDb()
  sqlite = created.sqlite
  db = created.db
  sqliteRef.current = sqlite
  seedWorkspace(sqlite)
  seedAdmin()
})

afterEach(async () => {
  await db.destroy()
  sqliteRef.current = null
})

describe('createWorkspaceBot', () => {
  test.each(['free', 'plus', 'team'] as const)(
    'an owner makes another creator private project a bot destination on %s',
    async (plan) => {
      seedUser(sqlite, 'creator')
      seedProject('private', { visibility: 'private' })
      sqlite
        .prepare(
          "UPDATE artifact_containers SET created_by_id = 'creator' WHERE id = 'private'",
        )
        .run()
      sqlite
        .prepare("UPDATE workspaces SET plan = ? WHERE id = 'ws1'")
        .run(plan)
      const result = await createWorkspaceBot(db, ADMIN, {
        name: 'Bot',
        projectId: 'private',
      })
      expect(result.kind).toBe('ok')
      expect(
        sqlite
          .prepare("SELECT count(*) AS n FROM users WHERE kind = 'bot'")
          .get(),
      ).toEqual({ n: 1 })
    },
  )

  test.each(['placement', 'admin', 'demoted-admin'] as const)(
    'bot creation rechecks %s at INSERT',
    async (change) => {
      seedProject('private', { visibility: 'private' })
      seedUser(sqlite, 'creator')
      if (change === 'demoted-admin')
        sqlite
          .prepare(
            "UPDATE workspace_members SET role = 'admin' WHERE user_id = 'admin1'",
          )
          .run()
      d1BatchHook.callback = () => {
        d1BatchHook.callback = null
        if (change === 'placement')
          sqlite
            .prepare(
              "UPDATE artifact_containers SET archived_at = '2026-02-01T00:00:00.000Z' WHERE id = 'private'",
            )
            .run()
        else
          sqlite
            .prepare(
              "UPDATE workspace_members SET role = 'member' WHERE user_id = 'admin1'",
            )
            .run()
      }
      const result = await createWorkspaceBot(db, ADMIN, {
        name: 'Bot',
        projectId: 'private',
      })
      expect(result.kind).toBe(
        change === 'placement' ? 'bot-destination-invalid' : 'forbidden',
      )
      if (change !== 'placement')
        expect(
          sqlite
            .prepare(
              "SELECT role FROM workspace_members WHERE user_id = 'admin1'",
            )
            .get(),
        ).toEqual({ role: 'member' })
      expect(
        sqlite
          .prepare("SELECT count(*) AS n FROM users WHERE kind = 'bot'")
          .get(),
      ).toEqual({ n: 0 })
      expect(
        sqlite
          .prepare(
            "SELECT count(*) AS n FROM audit_events WHERE action = 'bot.create'",
          )
          .get(),
      ).toEqual({ n: 0 })
    },
  )

  test('maps a failed creation batch to the existing conflict', async () => {
    seedProject('a')
    d1BatchHook.callback = () => {
      throw new Error('query failed')
    }
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(
      await createWorkspaceBot(db, ADMIN, { name: 'Reports', projectId: 'a' }),
    ).toEqual({ kind: 'bot-conflict' })
    expect(log.mock.calls).toEqual([
      [{ operation: 'bot.create', cause: 'Error', frames: expect.any(Array) }],
    ])
    log.mockRestore()
  })
  test('creates the bot, member, profile, family, credential, and audit', async () => {
    seedProject('proj1')
    const result = await createWorkspaceBot(db, ADMIN, {
      name: '  Deploy bot ',
      projectId: 'proj1',
    })
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.token.startsWith(BOT_TOKEN_PREFIX)).toBe(true)
    expect(result.email.endsWith(`@${BOT_EMAIL_DOMAIN}`)).toBe(true)
    // Lowercase local part.
    expect(result.email).toBe(result.email.toLowerCase())

    const user = sqlite
      .prepare(`SELECT * FROM users WHERE id = ?`)
      .get(result.botUserId) as Record<string, unknown>
    expect(user.kind).toBe('bot')
    expect(user.name).toBe('Deploy bot')
    expect(user.email_verified).toBe(1)
    expect(user.bot_stopped_at).toBeNull()

    const member = sqlite
      .prepare(
        `SELECT role, status FROM workspace_members WHERE user_id = ? AND workspace_id = 'ws1'`,
      )
      .get(result.botUserId) as Record<string, unknown>
    expect(member).toEqual({ role: 'member', status: 'active' })

    const authority = sqlite
      .prepare(
        `SELECT preset, status, project_id, project_name_snapshot FROM cli_family_authorities WHERE user_id = ?`,
      )
      .get(result.botUserId) as Record<string, unknown>
    expect(authority).toEqual({
      preset: 'agent',
      status: 'active',
      project_id: 'proj1',
      project_name_snapshot: 'Project proj1',
    })

    const credential = sqlite
      .prepare(
        `SELECT revoked_at FROM cli_refresh_credentials WHERE user_id = ?`,
      )
      .get(result.botUserId) as Record<string, unknown>
    expect(credential.revoked_at).toBeNull()

    const audits = auditRows('bot.create')
    expect(audits).toHaveLength(1)
    const detail = JSON.parse(audits[0]!.detail)
    expect(detail).toEqual({
      name: 'Deploy bot',
      project_id: 'proj1',
      project_ids: ['proj1'],
      project_name: 'Project proj1',
    })
    // No token, hash, or generated email in the audit detail.
    expect(audits[0]!.detail).not.toContain(result.token)
    expect(audits[0]!.detail).not.toContain(result.email)
  })

  test('adds a contributor grant for a private destination', async () => {
    seedProject('proj1', { visibility: 'private' })
    const result = await createWorkspaceBot(db, ADMIN, {
      name: 'Bot',
      projectId: 'proj1',
    })
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    const grant = sqlite
      .prepare(
        `SELECT role FROM project_share_defaults WHERE project_container_id = 'proj1' AND email = ?`,
      )
      .get(result.email) as Record<string, unknown>
    expect(grant).toEqual({ role: 'contributor' })
  })

  test('a Can post grant on a workspace-visible destination too', async () => {
    seedProject('proj1')
    const result = await createWorkspaceBot(db, ADMIN, {
      name: 'Bot',
      projectId: 'proj1',
    })
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    const grants = sqlite
      .prepare(`SELECT email, role FROM project_share_defaults`)
      .all()
    expect(grants).toEqual([{ email: result.email, role: 'contributor' }])
  })

  test('rejects non-admin actors', async () => {
    seedAdmin('member1', 'member')
    seedProject('proj1')
    const result = await createWorkspaceBot(
      db,
      { id: 'member1', workspaceId: 'ws1' },
      { name: 'Bot', projectId: 'proj1' },
    )
    expect(result.kind).toBe('forbidden')
  })

  test('rejects invalid names', async () => {
    seedProject('proj1')
    for (const name of [
      '',
      '   ',
      'a'.repeat(31),
      'bad\u200bname',
      'bad\u0007name',
    ]) {
      const result = await createWorkspaceBot(db, ADMIN, {
        name,
        projectId: 'proj1',
      })
      expect(result.kind).toBe('bot-name-invalid')
    }
  })

  test('rejects archived, missing, and cross-workspace destinations', async () => {
    seedProject('archived', { archived: true })
    sqlite
      .prepare(
        `INSERT INTO workspaces (id, hd, name, created_at, plan)
         VALUES ('ws2', NULL, 'Other', '2026-01-01T00:00:00.000Z', 'team')`,
      )
      .run()
    seedProject('foreign', { workspaceId: 'ws2' })
    for (const projectId of ['archived', 'missing', 'foreign']) {
      const result = await createWorkspaceBot(db, ADMIN, {
        name: 'Bot',
        projectId,
      })
      expect(result.kind).toBe('bot-destination-invalid')
    }
  })

  test('rejects a private destination at the audience limit', async () => {
    seedProject('proj1', { visibility: 'private' })
    const insert = sqlite.prepare(
      `INSERT INTO project_share_defaults (id, project_container_id, email, role, created_at, updated_at)
       VALUES (?, 'proj1', ?, 'viewer', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    for (let i = 0; i < 50; i++) insert.run(`g${i}`, `g${i}@example.com`)
    const result = await createWorkspaceBot(db, ADMIN, {
      name: 'Bot',
      projectId: 'proj1',
    })
    expect(result.kind).toBe('bot-destination-invalid')
  })

  test('enforces the free-plan cap of one active bot', async () => {
    seedProject('proj1')
    const first = await createWorkspaceBot(db, ADMIN, {
      name: 'Bot A',
      projectId: 'proj1',
    })
    expect(first.kind).toBe('ok')
    const second = await createWorkspaceBot(db, ADMIN, {
      name: 'Bot B',
      projectId: 'proj1',
    })
    expect(second.kind).toBe('bot-limit-reached')
  })

  test('a stopped bot frees the cap and its name', async () => {
    seedProject('proj1')
    const first = await createWorkspaceBot(db, ADMIN, {
      name: 'Bot A',
      projectId: 'proj1',
    })
    expect(first.kind).toBe('ok')
    if (first.kind !== 'ok') return
    await stopWorkspaceBot(db, ADMIN, first.botUserId)
    const second = await createWorkspaceBot(db, ADMIN, {
      name: 'Bot A',
      projectId: 'proj1',
    })
    expect(second.kind).toBe('ok')
  })

  test('duplicate active bot name reports bot-name-invalid', async () => {
    seedProject('proj1')
    const first = await createWorkspaceBot(db, ADMIN, {
      name: 'Bot A',
      projectId: 'proj1',
    })
    expect(first.kind).toBe('ok')
    sqlite.prepare(`UPDATE workspaces SET plan = 'team' WHERE id = 'ws1'`).run()
    const second = await createWorkspaceBot(db, ADMIN, {
      name: 'Bot A',
      projectId: 'proj1',
    })
    expect(second.kind).toBe('bot-name-invalid')
  })

  test('paid plans allow up to ten active bots', async () => {
    sqlite.prepare(`UPDATE workspaces SET plan = 'team' WHERE id = 'ws1'`).run()
    seedProject('proj1')
    for (let i = 0; i < 10; i++) {
      const result = await createWorkspaceBot(db, ADMIN, {
        name: `Bot ${i}`,
        projectId: 'proj1',
      })
      expect(result.kind).toBe('ok')
    }
    const over = await createWorkspaceBot(db, ADMIN, {
      name: 'Bot 10',
      projectId: 'proj1',
    })
    expect(over.kind).toBe('bot-limit-reached')
  })
})

describe('stopWorkspaceBot', () => {
  async function createBot(projectId = 'proj1') {
    const result = await createWorkspaceBot(db, ADMIN, {
      name: 'Bot',
      projectId,
    })
    if (result.kind !== 'ok') throw new Error(`create failed: ${result.kind}`)
    return result
  }

  test('revokes credentials, deletes sessions, removes membership and grants', async () => {
    seedProject('proj1', { visibility: 'private' })
    const bot = await createBot()
    // Simulate an issued CLI session.
    sqlite
      .prepare(
        `INSERT INTO sessions (id, user_id, token, expires_at, created_at, updated_at)
         VALUES ('bs1', ?, 'ass_bot', '2099-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run(bot.botUserId)

    const result = await stopWorkspaceBot(db, ADMIN, bot.botUserId)
    expect(result.kind).toBe('ok')

    const user = sqlite
      .prepare(`SELECT bot_stopped_at FROM users WHERE id = ?`)
      .get(bot.botUserId) as { bot_stopped_at: string | null }
    expect(user.bot_stopped_at).not.toBeNull()

    const credential = sqlite
      .prepare(
        `SELECT revoked_at FROM cli_refresh_credentials WHERE user_id = ?`,
      )
      .get(bot.botUserId) as { revoked_at: string | null }
    expect(credential.revoked_at).not.toBeNull()

    const sessions = sqlite
      .prepare(`SELECT COUNT(*) AS c FROM sessions WHERE user_id = ?`)
      .get(bot.botUserId) as { c: number }
    expect(sessions.c).toBe(0)

    const authority = sqlite
      .prepare(`SELECT status FROM cli_family_authorities WHERE user_id = ?`)
      .get(bot.botUserId) as { status: string }
    expect(authority.status).toBe('revoked')

    const member = sqlite
      .prepare(
        `SELECT status, removed_by FROM workspace_members WHERE user_id = ?`,
      )
      .get(bot.botUserId) as { status: string; removed_by: string }
    expect(member.status).toBe('removed')
    expect(member.removed_by).toBe('admin1')

    const grants = sqlite
      .prepare(
        `SELECT COUNT(*) AS c FROM project_share_defaults WHERE email = ?`,
      )
      .get(bot.email) as { c: number }
    expect(grants.c).toBe(0)

    expect(auditRows('bot.stop')).toHaveLength(1)
    expect(auditRows('cli.refresh_credential.revoke')).toHaveLength(1)
  })

  test('stop is idempotent: second stop writes nothing and keeps one audit', async () => {
    seedProject('proj1')
    const bot = await createBot()
    await stopWorkspaceBot(db, ADMIN, bot.botUserId)
    const stoppedAt = (
      sqlite
        .prepare(`SELECT bot_stopped_at FROM users WHERE id = ?`)
        .get(bot.botUserId) as { bot_stopped_at: string }
    ).bot_stopped_at
    const second = await stopWorkspaceBot(db, ADMIN, bot.botUserId)
    expect(second.kind).toBe('ok')
    const after = sqlite
      .prepare(`SELECT bot_stopped_at FROM users WHERE id = ?`)
      .get(bot.botUserId) as { bot_stopped_at: string }
    expect(after.bot_stopped_at).toBe(stoppedAt)
    expect(auditRows('bot.stop')).toHaveLength(1)
  })

  test('stopping a bot whose credentials all expired succeeds with bot.stop only', async () => {
    seedProject('proj1')
    const bot = await createBot()
    sqlite
      .prepare(
        `UPDATE cli_refresh_credentials SET expires_at = '2020-01-01T00:00:00.000Z' WHERE user_id = ?`,
      )
      .run(bot.botUserId)
    const result = await stopWorkspaceBot(db, ADMIN, bot.botUserId)
    expect(result.kind).toBe('ok')
    expect(auditRows('bot.stop')).toHaveLength(1)
    expect(auditRows('cli.refresh_credential.revoke')).toHaveLength(0)
  })

  test('releases an empty bridge fallback project when the bot stops', async () => {
    seedProject('proj1')
    const bot = await createBot()
    const source = sqlite
      .prepare(
        `SELECT family_id, agent_profile_id
         FROM cli_family_authorities WHERE user_id = ? AND status = 'active'`,
      )
      .get(bot.botUserId) as { family_id: string; agent_profile_id: string }
    sqlite
      .prepare(
        `INSERT INTO bridge_authorities (
          id, workspace_id, bot_user_id, agent_profile_id, source_kind,
          source_installation_id, external_workspace_id, fallback_project_id,
          created_at, updated_at
        ) VALUES ('bridge-1', 'ws1', ?, ?, 'qm', 'install-1', 'slack-ws-1',
          'proj1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run(bot.botUserId, source.agent_profile_id)
    sqlite
      .prepare(
        `UPDATE cli_family_authorities SET bridge_authority_id = 'bridge-1'
         WHERE family_id = ?`,
      )
      .run(source.family_id)

    await stopWorkspaceBot(db, ADMIN, bot.botUserId)

    expect(
      sqlite
        .prepare(
          `SELECT fallback_project_id FROM bridge_authorities WHERE id = 'bridge-1'`,
        )
        .get(),
    ).toEqual({ fallback_project_id: null })
    await expect(
      deleteProjectContainer(db, 'ws1', 'proj1', ADMIN),
    ).resolves.toBe('ok')
  })

  test('rejects humans and unknown users as not-found', async () => {
    seedUser(sqlite, 'human1')
    expect((await stopWorkspaceBot(db, ADMIN, 'human1')).kind).toBe('not-found')
    expect((await stopWorkspaceBot(db, ADMIN, 'nope')).kind).toBe('not-found')
  })
})

describe('reissueWorkspaceBotCredential', () => {
  async function createBot() {
    seedProject('proj1')
    const result = await createWorkspaceBot(db, ADMIN, {
      name: 'Bot',
      projectId: 'proj1',
    })
    if (result.kind !== 'ok') throw new Error(`create failed: ${result.kind}`)
    return result
  }

  test('keeps a failed reissue retryable', async () => {
    const bot = await createBot()
    d1BatchHook.callback = () => {
      throw new Error('query failed')
    }
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    expect(
      await reissueWorkspaceBotCredential(db, ADMIN, bot.botUserId),
    ).toEqual({ kind: 'bot-conflict' })
    expect(log.mock.calls).toEqual([
      [{ operation: 'bot.reissue', cause: 'Error', frames: expect.any(Array) }],
    ])
    log.mockRestore()
  })
  test('supersedes the old family, revokes the unused old token, keeps the profile', async () => {
    const bot = await createBot()
    const profileBefore = sqlite
      .prepare(`SELECT id FROM agent_profiles WHERE user_id = ?`)
      .get(bot.botUserId) as { id: string }

    const result = await reissueWorkspaceBotCredential(db, ADMIN, bot.botUserId)
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.token.startsWith(BOT_TOKEN_PREFIX)).toBe(true)
    expect(result.token).not.toBe(bot.token)

    const authorities = sqlite
      .prepare(
        `SELECT status, agent_profile_id FROM cli_family_authorities WHERE user_id = ? ORDER BY created_at`,
      )
      .all(bot.botUserId) as Array<{
      status: string
      agent_profile_id: string
    }>
    expect(authorities.map((a) => a.status).sort()).toEqual([
      'active',
      'superseded',
    ])
    for (const authority of authorities) {
      expect(authority.agent_profile_id).toBe(profileBefore.id)
    }

    const credentials = sqlite
      .prepare(
        `SELECT revoked_at FROM cli_refresh_credentials WHERE user_id = ? ORDER BY created_at`,
      )
      .all(bot.botUserId) as Array<{ revoked_at: string | null }>
    expect(credentials).toHaveLength(2)
    // Old credential revoked even though it was never used.
    expect(credentials.filter((c) => c.revoked_at === null)).toHaveLength(1)

    expect(auditRows('bot.credential.reissue')).toHaveLength(1)
  })

  test('exactly one active family after concurrent-style repeat reissues', async () => {
    const bot = await createBot()
    await reissueWorkspaceBotCredential(db, ADMIN, bot.botUserId)
    await reissueWorkspaceBotCredential(db, ADMIN, bot.botUserId)
    const active = sqlite
      .prepare(
        `SELECT COUNT(*) AS c FROM cli_family_authorities WHERE user_id = ? AND status = 'active'`,
      )
      .get(bot.botUserId) as { c: number }
    expect(active.c).toBe(1)
  })

  test('preserves the stable bridge authority across credential reissue', async () => {
    const bot = await createBot()
    const source = sqlite
      .prepare(
        `SELECT family_id, agent_profile_id
         FROM cli_family_authorities WHERE user_id = ? AND status = 'active'`,
      )
      .get(bot.botUserId) as { family_id: string; agent_profile_id: string }
    sqlite
      .prepare(
        `INSERT INTO bridge_authorities (
          id, workspace_id, bot_user_id, agent_profile_id, source_kind,
          source_installation_id, external_workspace_id, fallback_project_id,
          created_at, updated_at
        ) VALUES ('bridge-1', 'ws1', ?, ?, 'qm', 'install-1', 'slack-ws-1',
          'proj1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run(bot.botUserId, source.agent_profile_id)
    sqlite
      .prepare(
        `UPDATE cli_family_authorities SET bridge_authority_id = 'bridge-1'
         WHERE family_id = ?`,
      )
      .run(source.family_id)

    const result = await reissueWorkspaceBotCredential(db, ADMIN, bot.botUserId)
    expect(result.kind).toBe('ok')
    expect(
      sqlite
        .prepare(
          `SELECT bridge_authority_id FROM cli_family_authorities
           WHERE user_id = ? AND status = 'active'`,
        )
        .get(bot.botUserId),
    ).toEqual({ bridge_authority_id: 'bridge-1' })
  })

  test('preserves a bridge authority attached during credential reissue', async () => {
    const bot = await createBot()
    const source = sqlite
      .prepare(
        `SELECT family_id, agent_profile_id
         FROM cli_family_authorities WHERE user_id = ? AND status = 'active'`,
      )
      .get(bot.botUserId) as { family_id: string; agent_profile_id: string }
    d1BatchHook.callback = () => {
      d1BatchHook.callback = null
      sqlite
        .prepare(
          `INSERT INTO bridge_authorities (
            id, workspace_id, bot_user_id, agent_profile_id, source_kind,
            source_installation_id, external_workspace_id, fallback_project_id,
            created_at, updated_at
          ) VALUES ('bridge-race', 'ws1', ?, ?, 'qm', 'install-1',
            'slack-ws-1', 'proj1', '2026-01-01T00:00:00.000Z',
            '2026-01-01T00:00:00.000Z')`,
        )
        .run(bot.botUserId, source.agent_profile_id)
      sqlite
        .prepare(
          `UPDATE cli_family_authorities
           SET bridge_authority_id = 'bridge-race' WHERE family_id = ?`,
        )
        .run(source.family_id)
    }

    const result = await reissueWorkspaceBotCredential(db, ADMIN, bot.botUserId)

    expect(result.kind).toBe('ok')
    expect(
      sqlite
        .prepare(
          `SELECT bridge_authority_id FROM cli_family_authorities
           WHERE user_id = ? AND status = 'active'`,
        )
        .get(bot.botUserId),
    ).toEqual({ bridge_authority_id: 'bridge-race' })
  })

  test('rejects stopped bots', async () => {
    const bot = await createBot()
    await stopWorkspaceBot(db, ADMIN, bot.botUserId)
    const result = await reissueWorkspaceBotCredential(db, ADMIN, bot.botUserId)
    expect(result.kind).toBe('bot-stopped')
  })

  test('rejects when the destination project was deleted', async () => {
    const bot = await createBot()
    // Project deletion detaches non-live authorities: emulate the detach.
    sqlite
      .prepare(
        `UPDATE cli_family_authorities SET project_id = NULL WHERE user_id = ?`,
      )
      .run(bot.botUserId)
    const result = await reissueWorkspaceBotCredential(db, ADMIN, bot.botUserId)
    expect(result.kind).toBe('bot-destination-invalid')
  })
})

describe('listWorkspaceBots', () => {
  test('reports status, destination, and auth-refresh time', async () => {
    seedProject('proj1')
    const created = await createWorkspaceBot(db, ADMIN, {
      name: 'Bot',
      projectId: 'proj1',
    })
    expect(created.kind).toBe('ok')
    if (created.kind !== 'ok') return
    const [bot] = await listWorkspaceBots(db, 'ws1')
    expect(bot).toMatchObject({
      id: created.botUserId,
      name: 'Bot',
      email: created.email,
      botStoppedAt: null,
      projectId: 'proj1',
      projectName: 'Project proj1',
      credentialLive: true,
    })

    // Expired credential → credentialLive false, bot still listed.
    sqlite
      .prepare(
        `UPDATE cli_refresh_credentials SET expires_at = '2020-01-01T00:00:00.000Z'`,
      )
      .run()
    const [expired] = await listWorkspaceBots(db, 'ws1')
    expect(expired!.credentialLive).toBe(false)
    expect(expired!.botStoppedAt).toBeNull()

    await stopWorkspaceBot(db, ADMIN, created.botUserId)
    const [stopped] = await listWorkspaceBots(db, 'ws1')
    expect(stopped!.botStoppedAt).not.toBeNull()
  })
})

describe('ordinary bot approved destinations', () => {
  test('keeps issued authentication and primary while adding private placement, then revokes only posting', async () => {
    seedProject('a')
    seedProject('b', { visibility: 'private' })
    const created = await createWorkspaceBot(db, ADMIN, {
      name: 'Reports',
      projectId: 'a',
    })
    if (created.kind !== 'ok') throw new Error(created.kind)
    const { refreshCliSession } =
      await import('../cli/cli-refresh-credentials.server')
    const { resolveCliAuthorityBySessionToken } =
      await import('../cli/cli-authority.server')
    const { isAgentPublishableDestination } = await import('~/modules/access')
    const session = await refreshCliSession(
      db,
      created.token,
      'rotation-one',
      'test-secret',
    )
    if (session.kind !== 'ok') throw new Error(session.kind)
    const authority = await resolveCliAuthorityBySessionToken(
      session.sessionToken,
    )
    if (!authority || authority === 'denied' || authority.kind !== 'agent')
      throw new Error('missing agent')
    const user = {
      id: created.botUserId,
      workspaceId: 'ws1',
      email: created.email,
    }
    const { updateWorkspaceBotDestinations } =
      await import('./bot-destinations.server')
    let bot = (await listWorkspaceBots(db, 'ws1'))[0]!
    expect(
      await updateWorkspaceBotDestinations(db, ADMIN, {
        botUserId: bot.id,
        projectId: 'a',
        projectIds: ['a', 'b', 'b'],
        revision: bot.destinationRevision!,
      }),
    ).toEqual({ kind: 'ok' })
    expect(await isAgentPublishableDestination(db, user, authority, 'b')).toBe(
      true,
    )
    expect(await isAgentPublishableDestination(db, user, authority, 'a')).toBe(
      true,
    )
    expect(
      await resolveCliAuthorityBySessionToken(session.sessionToken),
    ).toMatchObject({
      projectId: 'a',
      approvedProjects: [{ id: 'a' }, { id: 'b' }],
    })
    expect(
      (
        await refreshCliSession(
          db,
          session.refreshToken,
          'rotation-two',
          'test-secret',
        )
      ).kind,
    ).toBe('ok')
    const stale = bot.destinationRevision!
    bot = (await listWorkspaceBots(db, 'ws1'))[0]!
    expect(
      await updateWorkspaceBotDestinations(db, ADMIN, {
        botUserId: bot.id,
        projectId: 'a',
        projectIds: ['a'],
        revision: bot.destinationRevision!,
      }),
    ).toEqual({ kind: 'ok' })
    expect(await isAgentPublishableDestination(db, user, authority, 'b')).toBe(
      false,
    )
    expect(await isAgentPublishableDestination(db, user, authority, 'a')).toBe(
      true,
    )
    expect(
      await db
        .selectFrom('project_share_defaults')
        .select('role')
        .where('project_container_id', '=', 'b')
        .where('email', '=', created.email)
        .execute(),
    ).toEqual([{ role: 'contributor' }])
    expect(
      await updateWorkspaceBotDestinations(db, ADMIN, {
        botUserId: bot.id,
        projectId: 'a',
        projectIds: ['a', 'b'],
        revision: stale,
      }),
    ).toEqual({ kind: 'bot-conflict' })
    expect(auditRows('bot.destinations.update')).toHaveLength(2)
  })

  test.each([
    'empty',
    'primary-outside',
    'archived',
    'foreign',
    'quota',
    'non-admin',
    'demoted',
    'stopped',
  ] as const)(
    'rejects %s without partial approvals, grants or audit',
    async (mode) => {
      seedProject('a')
      seedProject('b', {
        visibility: 'private',
        archived: mode === 'archived',
      })
      const created = await createWorkspaceBot(db, ADMIN, {
        name: 'Reports',
        projectId: 'a',
      })
      if (created.kind !== 'ok') throw new Error(created.kind)
      if (mode === 'foreign') {
        sqlite.exec(
          "INSERT INTO workspaces (id,name,created_at) VALUES ('ws2','Other','2026-01-01')",
        )
        sqlite
          .prepare(
            "UPDATE artifact_containers SET workspace_id = 'ws2' WHERE id = 'b'",
          )
          .run()
      }
      if (mode === 'quota')
        for (let i = 0; i < 100; i++)
          sqlite
            .prepare(
              "INSERT INTO project_share_defaults (id,project_container_id,email,role,created_by_id,created_at,updated_at) VALUES (?,'b',?,'viewer','admin1','2026-01-01','2026-01-01')",
            )
            .run(`grant-${i}`, `viewer${i}@example.com`)
      if (mode === 'non-admin')
        sqlite
          .prepare(
            "UPDATE workspace_members SET role = 'member' WHERE user_id = 'admin1'",
          )
          .run()
      if (mode === 'stopped')
        await stopWorkspaceBot(db, ADMIN, created.botUserId)
      const bot = (await listWorkspaceBots(db, 'ws1'))[0]!
      if (mode === 'demoted')
        d1BatchHook.callback = () => {
          d1BatchHook.callback = null
          sqlite
            .prepare(
              "UPDATE workspace_members SET role = 'member' WHERE user_id = 'admin1'",
            )
            .run()
        }
      const { updateWorkspaceBotDestinations } =
        await import('./bot-destinations.server')
      const result = await updateWorkspaceBotDestinations(db, ADMIN, {
        botUserId: bot.id,
        projectId: mode === 'primary-outside' ? 'b' : 'a',
        projectIds:
          mode === 'empty'
            ? []
            : mode === 'primary-outside'
              ? ['a']
              : ['a', 'b'],
        revision: bot.destinationRevision!,
      })
      if (mode === 'demoted') expect(result.kind).toBe('bot-conflict')
      expect(result.kind).not.toBe('ok')
      expect(
        await db
          .selectFrom('bot_destination_projects')
          .select('project_id')
          .execute(),
      ).toEqual([{ project_id: 'a' }])
      expect(auditRows('bot.destinations.update')).toHaveLength(0)
    },
  )

  test('adding a destination where the bot only views raises it to Can post', async () => {
    seedProject('a')
    seedProject('b', { visibility: 'private' })
    const created = await createWorkspaceBot(db, ADMIN, {
      name: 'Reports',
      projectId: 'a',
    })
    if (created.kind !== 'ok') throw new Error(created.kind)
    sqlite
      .prepare(
        "INSERT INTO project_share_defaults (id,project_container_id,email,role,created_by_id,created_at,updated_at) VALUES ('grant-b','b',?,'viewer','admin1','2026-01-01','2026-01-01')",
      )
      .run(created.email)
    const bot = (await listWorkspaceBots(db, 'ws1'))[0]!
    expect(bot.viewerProjects).toEqual([{ id: 'b', name: 'Project b' }])
    const { updateWorkspaceBotDestinations } =
      await import('./bot-destinations.server')
    expect(
      await updateWorkspaceBotDestinations(db, ADMIN, {
        botUserId: bot.id,
        projectId: 'a',
        projectIds: ['a', 'b'],
        viewerProjectIds: [],
        revision: bot.destinationRevision!,
      }),
    ).toEqual({ kind: 'ok' })
    expect(
      await db
        .selectFrom('project_share_defaults')
        .select('role')
        .where('project_container_id', '=', 'b')
        .where('email', '=', created.email)
        .execute(),
    ).toEqual([{ role: 'contributor' }])
  })

  test.each(['became-private', 'grant-removed'])(
    'provisions private placement when replacing primary: %s',
    async (change) => {
      seedProject('a')
      seedProject('b', {
        visibility: change === 'grant-removed' ? 'private' : 'workspace',
      })
      const created = await createWorkspaceBot(db, ADMIN, {
        name: 'Reports',
        projectId: 'a',
        projectIds: ['a', 'b'],
      })
      if (created.kind !== 'ok') throw new Error(created.kind)
      await db
        .updateTable('artifact_containers')
        .set({ base_visibility: 'private' })
        .where('id', '=', 'b')
        .execute()
      await db
        .deleteFrom('project_share_defaults')
        .where('project_container_id', '=', 'b')
        .execute()
      const { updateWorkspaceBotDestinations } =
        await import('./bot-destinations.server')
      const bot = (await listWorkspaceBots(db, 'ws1'))[0]!
      expect(
        await updateWorkspaceBotDestinations(db, ADMIN, {
          botUserId: bot.id,
          projectId: 'b',
          projectIds: ['a', 'b'],
          revision: bot.destinationRevision!,
        }),
      ).toEqual({ kind: 'ok' })
      expect(
        await db
          .selectFrom('project_share_defaults')
          .select(['role', 'created_by_id'])
          .where('project_container_id', '=', 'b')
          .where('email', '=', created.email)
          .execute(),
      ).toEqual([{ role: 'contributor', created_by_id: ADMIN.id }])
      expect((await listWorkspaceBots(db, 'ws1'))[0]!.projectId).toBe('b')
    },
  )

  test('replaces primary explicitly and reissues the current set without changing grants', async () => {
    seedProject('a')
    seedProject('b')
    const created = await createWorkspaceBot(db, ADMIN, {
      name: 'Reports',
      projectId: 'a',
      projectIds: ['a', 'b'],
    })
    if (created.kind !== 'ok') throw new Error(created.kind)
    const { updateWorkspaceBotDestinations } =
      await import('./bot-destinations.server')
    const bot = (await listWorkspaceBots(db, 'ws1'))[0]!
    expect(
      await updateWorkspaceBotDestinations(db, ADMIN, {
        botUserId: bot.id,
        projectId: 'b',
        projectIds: ['b'],
        revision: bot.destinationRevision!,
      }),
    ).toEqual({ kind: 'ok' })
    expect((await reissueWorkspaceBotCredential(db, ADMIN, bot.id)).kind).toBe(
      'ok',
    )
    expect((await listWorkspaceBots(db, 'ws1'))[0]).toMatchObject({
      projectId: 'b',
      approvedProjects: [{ id: 'b' }],
    })
    expect(JSON.parse(auditRows('bot.destinations.update')[0]!.detail)).toEqual(
      { name: 'Reports', project_id: 'b', project_ids: ['b'] },
    )
  })
})

test.each(['contributor', 'manager'] as const)(
  'adding a private destination reuses an existing %s at full quota',
  async (role) => {
    seedProject('a')
    seedProject('b', { visibility: 'private' })
    const created = await createWorkspaceBot(db, ADMIN, {
      name: 'Reports',
      projectId: 'a',
    })
    if (created.kind !== 'ok') throw new Error(created.kind)
    for (let i = 0; i < 50; i++)
      sqlite
        .prepare(
          "INSERT INTO project_share_defaults (id,project_container_id,email,role,created_by_id,created_at,updated_at) VALUES (?,'b',?,?,'admin1','2026-01-01','2026-01-01')",
        )
        .run(
          `existing-${i}`,
          i === 0 ? created.email.toUpperCase() : `viewer${i}@example.com`,
          i === 0 ? role : 'viewer',
        )
    const before = await db
      .selectFrom('project_share_defaults')
      .selectAll()
      .orderBy('id')
      .execute()
    const bot = (await listWorkspaceBots(db, 'ws1'))[0]!
    const { updateWorkspaceBotDestinations } =
      await import('./bot-destinations.server')
    expect(
      await updateWorkspaceBotDestinations(db, ADMIN, {
        botUserId: bot.id,
        projectId: 'a',
        projectIds: ['a', 'b'],
        revision: bot.destinationRevision!,
      }),
    ).toEqual({ kind: 'ok' })
    expect(
      await db
        .selectFrom('project_share_defaults')
        .selectAll()
        .orderBy('id')
        .execute(),
    ).toEqual(before)
  },
)

test('secondary approval blocks deletion while live and is detached after stop', async () => {
  seedProject('a')
  seedProject('b')
  const created = await createWorkspaceBot(db, ADMIN, {
    name: 'Reports',
    projectId: 'a',
    projectIds: ['a', 'b'],
  })
  if (created.kind !== 'ok') throw new Error(created.kind)
  expect(await deleteProjectContainer(db, 'ws1', 'b', ADMIN)).toEqual({
    kind: 'has-agent-credentials',
    holderName: 'Reports',
  })
  await stopWorkspaceBot(db, ADMIN, created.botUserId)
  expect(await deleteProjectContainer(db, 'ws1', 'b', ADMIN)).toBe('ok')
})

test.each([
  'healthy',
  'constraint',
  'placement',
  'destination-trigger',
  'wrapped',
  'unrelated',
])('real destinations action handles %s batch', async (mode) => {
  seedProject('a')
  seedProject('b')
  const created = await createWorkspaceBot(db, ADMIN, {
    name: 'Reports',
    projectId: 'a',
  })
  if (created.kind !== 'ok') throw new Error(created.kind)
  const [bot] = await listWorkspaceBots(db, 'ws1')
  if (!bot) throw new Error('Missing bot')
  d1BatchHook.callback = () => {
    if (mode === 'constraint')
      sqlite
        .prepare(
          "INSERT INTO workspaces SELECT * FROM workspaces WHERE id = 'ws1'",
        )
        .run()
    if (mode === 'placement')
      throw new Error('D1_ERROR: link publication mutation missing')
    if (mode === 'destination-trigger')
      throw new Error('D1_ERROR: invalid bot destination: SQLITE_CONSTRAINT')
    if (mode === 'wrapped')
      throw new Error('D1 batch rejected', {
        cause: new Error('link publication mutation missing'),
      })
    if (mode === 'unrelated')
      throw new Error('constraint metadata query unavailable')
  }
  const handler = createRequestHandler(
    {
      entry: {
        module: { ...serverEntry, default: () => new Response('document') },
      },
      routes: {
        bots: {
          id: 'bots',
          path: 'settings/bots',
          module: {
            default: () => null,
            middleware: [settingsAdminMiddleware],
            action: (args) =>
              botsAction({ ...args, params: {}, pattern: '/settings/bots' }),
          },
        },
      },
      assets: {
        routes: {},
        entry: { module: '', imports: [] },
        url: '',
        version: 'test',
      },
      publicPath: '/',
      assetsBuildDirectory: 'build/client',
      future: {},
      ssr: true,
      isSpaMode: false,
      prerender: [],
      routeDiscovery: { mode: 'initial', manifestPath: '/__manifest' },
    },
    'test',
  )
  const request = new Request('https://example.test/settings/bots.data', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      intent: 'destinations',
      botUserId: bot.id,
      projectId: 'a',
      projectIds: ['a', 'b'],
      revision: bot.destinationRevision,
    }),
  })
  const context = createRequestContext(request)
  context.set(userContext, {
    ...ADMIN,
    kind: 'human',
    hd: null,
    msTenantId: null,
    email: 'admin@example.test',
    emailVerified: true,
    name: null,
    image: null,
    locale: null,
  })
  const log = vi.spyOn(console, 'error').mockImplementation(() => {})
  const response = await handler(request, context)
  expect(response.status).toBe(
    mode === 'healthy' ? 200 : mode === 'unrelated' ? 500 : 409,
  )
  if (!response.body) throw new Error('Missing action result')
  const result = await UNSAFE_decodeViaTurboStream(response.body, globalThis)
  if (mode === 'healthy') {
    expect(result.value).toEqual({
      data: { ok: true, code: 'ok', intent: 'destinations' },
    })
    expect(log).not.toHaveBeenCalled()
  } else if (mode === 'unrelated') {
    expect(log.mock.calls).toEqual([
      [
        {
          operation: 'router.error',
          cause: 'Error',
          frames: expect.any(Array),
          method: 'POST',
          routeId: 'bots',
        },
      ],
    ])
  } else {
    expect(result.value).toMatchObject({
      data: { ok: false, code: 'bot-conflict', intent: 'destinations' },
    })
    expect(log.mock.calls).toEqual([
      [
        {
          operation: 'bot.destinations',
          cause: 'Error',
          ...((mode === 'placement' || mode === 'destination-trigger') && {
            code: 'D1_ERROR',
          }),
          ...(mode === 'wrapped' && { innerCause: 'Error' }),
          frames: expect.any(Array),
        },
      ],
    ])
  }
  log.mockRestore()
})

describe('bots a project manager issues', () => {
  const MANAGER = { id: 'mgr', workspaceId: 'ws1' }

  function grantRole(projectId: string, email: string, role: string) {
    sqlite
      .prepare(
        "INSERT INTO project_share_defaults (id,project_container_id,email,role,created_by_id,created_at,updated_at) VALUES (?,?,?,?,'admin1','2026-01-01','2026-01-01')",
      )
      .run(`${projectId}-${email}`, projectId, email, role)
  }

  function setManagerRole(role: string) {
    sqlite
      .prepare(
        "UPDATE project_share_defaults SET role = ? WHERE email = 'mgr@example.com'",
      )
      .run(role)
  }

  function rolesOf(email: string) {
    return sqlite
      .prepare(
        'SELECT project_container_id AS project, role FROM project_share_defaults WHERE lower(email) = lower(?) ORDER BY project_container_id',
      )
      .all(email)
  }

  function destinationsOf(botUserId: string) {
    return sqlite
      .prepare(
        "SELECT d.project_id AS project FROM bot_destination_projects d JOIN cli_family_authorities f ON f.family_id = d.family_id WHERE f.user_id = ? AND f.status = 'active' ORDER BY d.project_id",
      )
      .all(botUserId)
  }

  function botCount() {
    return sqlite
      .prepare("SELECT count(*) AS n FROM users WHERE kind = 'bot'")
      .get()
  }

  beforeEach(() => {
    sqlite.prepare("UPDATE workspaces SET plan = 'plus' WHERE id = 'ws1'").run()
    seedAdmin('mgr', 'member')
    seedProject('proj1', { visibility: 'private' })
    seedProject('proj2', { visibility: 'private' })
    grantRole('proj1', 'mgr@example.com', 'manager')
  })

  async function issue(role: 'contributor' | 'viewer' = 'contributor') {
    const result = await createProjectBot(db, MANAGER, {
      name: 'Reports',
      projectId: 'proj1',
      role,
    })
    if (result.kind !== 'ok') throw new Error(result.kind)
    return result
  }

  test('a manager who is not an admin issues a bot that posts only into that project', async () => {
    const bot = await issue()
    expect(bot.token.startsWith(BOT_TOKEN_PREFIX)).toBe(true)
    expect(rolesOf(bot.email)).toEqual([
      { project: 'proj1', role: 'contributor' },
    ])
    expect(destinationsOf(bot.botUserId)).toEqual([{ project: 'proj1' }])
    const audits = sqlite
      .prepare(
        "SELECT actor_user_id, subject_id, detail FROM audit_events WHERE action = 'bot.create'",
      )
      .all() as { actor_user_id: string; subject_id: string; detail: string }[]
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      actor_user_id: 'mgr',
      subject_id: bot.botUserId,
    })
    expect(JSON.parse(audits[0]!.detail)).toMatchObject({
      project_id: 'proj1',
      project_ids: ['proj1'],
      role: 'contributor',
    })
  })

  test('a read-only bot holds Can view and posts nowhere', async () => {
    const bot = await issue('viewer')
    expect(rolesOf(bot.email)).toEqual([{ project: 'proj1', role: 'viewer' }])
    expect(destinationsOf(bot.botUserId)).toEqual([])
  })

  test('the admin bot table names the project and the person who issued the bot', async () => {
    const bot = await issue()
    const adminBot = await createWorkspaceBot(db, ADMIN, {
      name: 'Admin bot',
      projectId: 'proj1',
    })
    if (adminBot.kind !== 'ok') throw new Error(adminBot.kind)
    const rows = await listWorkspaceBots(db, 'ws1')
    expect(rows.find((row) => row.id === bot.botUserId)).toMatchObject({
      issuedFor: {
        projectId: 'proj1',
        projectName: 'Project proj1',
        issuedByName: 'User mgr',
        issuedByEmail: 'mgr@example.com',
      },
    })
    expect(rows.find((row) => row.id === adminBot.botUserId)).toMatchObject({
      issuedFor: null,
    })
  })

  test('the project lists only the bots issued for it, and only to its managers', async () => {
    const mine = await issue()
    const adminBot = await createWorkspaceBot(db, ADMIN, {
      name: 'Admin bot',
      projectId: 'proj1',
    })
    expect(adminBot.kind).toBe('ok')
    const listed = await listProjectBots(db, MANAGER, 'proj1')
    expect(listed?.map((bot) => bot.id)).toEqual([mine.botUserId])
    expect(await listProjectBots(db, MANAGER, 'proj2')).toBeNull()
  })

  test.each([
    ['a contributor', 'contributor', 'proj1', 'contributor', 'forbidden'],
    [
      'a manager of another project',
      'manager',
      'proj2',
      'contributor',
      'forbidden',
    ],
    [
      'a role above Can post',
      'manager',
      'proj1',
      'manager',
      'bot-role-invalid',
    ],
  ] as const)(
    'refuses %s',
    async (_label, actorRole, projectId, botRole, expected) => {
      setManagerRole(actorRole)
      const result = await createProjectBot(db, MANAGER, {
        name: 'Reports',
        projectId,
        role: botRole,
      })
      expect(result.kind).toBe(expected)
      expect(botCount()).toEqual({ n: 0 })
    },
  )

  test('the plan bot cap applies to managers too', async () => {
    sqlite.prepare("UPDATE workspaces SET plan = 'free' WHERE id = 'ws1'").run()
    await issue()
    const second = await createProjectBot(db, MANAGER, {
      name: 'Second',
      projectId: 'proj1',
      role: 'contributor',
    })
    expect(second.kind).toBe('bot-limit-reached')
  })

  test('a manager demoted while the bot is being created leaves no bot', async () => {
    d1BatchHook.callback = () => {
      d1BatchHook.callback = null
      setManagerRole('contributor')
    }
    const result = await createProjectBot(db, MANAGER, {
      name: 'Reports',
      projectId: 'proj1',
      role: 'contributor',
    })
    expect(result.kind).toBe('forbidden')
    expect(botCount()).toEqual({ n: 0 })
  })

  test('the manager reissues and stops the bot, and loses both when no longer manager', async () => {
    const bot = await issue()
    expect(
      (await reissueWorkspaceBotCredential(db, MANAGER, bot.botUserId)).kind,
    ).toBe('ok')
    setManagerRole('contributor')
    expect(
      await reissueWorkspaceBotCredential(db, MANAGER, bot.botUserId),
    ).toEqual({ kind: 'forbidden' })
    expect(await stopWorkspaceBot(db, MANAGER, bot.botUserId)).toEqual({
      kind: 'forbidden',
    })
    expect(await listProjectBots(db, MANAGER, 'proj1')).toBeNull()
    setManagerRole('manager')
    expect(await stopWorkspaceBot(db, MANAGER, bot.botUserId)).toEqual({
      kind: 'ok',
    })
    expect(auditRows('bot.stop')).toHaveLength(1)
  })

  test('an admin keeps full control of a bot a manager issued', async () => {
    const bot = await issue()
    expect(
      (await reissueWorkspaceBotCredential(db, ADMIN, bot.botUserId)).kind,
    ).toBe('ok')
    expect(await stopWorkspaceBot(db, ADMIN, bot.botUserId)).toEqual({
      kind: 'ok',
    })
  })

  test('a manager cannot reissue or stop a bot an admin issued', async () => {
    const adminBot = await createWorkspaceBot(db, ADMIN, {
      name: 'Admin bot',
      projectId: 'proj1',
    })
    if (adminBot.kind !== 'ok') throw new Error(adminBot.kind)
    expect(
      await reissueWorkspaceBotCredential(db, MANAGER, adminBot.botUserId),
    ).toEqual({ kind: 'forbidden' })
    expect(await stopWorkspaceBot(db, MANAGER, adminBot.botUserId)).toEqual({
      kind: 'forbidden',
    })
  })

  test('once an admin gives the bot another project, the manager can stop it but not take a new token', async () => {
    const bot = await issue()
    const [row] = await listWorkspaceBots(db, 'ws1')
    const { updateWorkspaceBotDestinations } =
      await import('./bot-destinations.server')
    expect(
      await updateWorkspaceBotDestinations(db, ADMIN, {
        botUserId: bot.botUserId,
        projectId: 'proj1',
        projectIds: ['proj1', 'proj2'],
        revision: row!.destinationRevision!,
      }),
    ).toEqual({ kind: 'ok' })
    expect(
      await reissueWorkspaceBotCredential(db, MANAGER, bot.botUserId),
    ).toEqual({ kind: 'forbidden' })
    expect(await stopWorkspaceBot(db, MANAGER, bot.botUserId)).toEqual({
      kind: 'ok',
    })
  })
})

describe('project bots action', () => {
  async function post(body: Record<string, unknown>, flags = 'bot-members') {
    const { env } = await import('cloudflare:workers')
    Object.assign(env, { DEV_FLAGS: flags })
    const request = new Request('https://example.test/projects/proj1/bots', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    const context = createRequestContext(request)
    context.set(userContext, {
      id: 'mgr',
      workspaceId: 'ws1',
      kind: 'human',
      hd: null,
      msTenantId: null,
      email: 'mgr@example.com',
      emailVerified: true,
      name: null,
      image: null,
      locale: null,
    })
    const result = (await projectBotsAction({
      request,
      context,
      params: { id: 'proj1' },
      pattern: '/projects/:id/bots',
      url: new URL(request.url),
    } as Parameters<typeof projectBotsAction>[0])) as unknown as {
      data: Record<string, unknown>
      init: { status?: number } | null
    }
    return { status: result.init?.status, body: result.data }
  }

  beforeEach(() => {
    seedAdmin('mgr', 'member')
    seedProject('proj1', { visibility: 'private' })
    sqlite
      .prepare(
        "INSERT INTO project_share_defaults (id,project_container_id,email,role,created_by_id,created_at,updated_at) VALUES ('g','proj1','mgr@example.com','manager','admin1','2026-01-01','2026-01-01')",
      )
      .run()
  })

  test('a manager creates a bot and gets its token', async () => {
    const created = await post({
      intent: 'create',
      name: 'Reports',
      role: 'contributor',
    })
    expect(created.status).toBe(200)
    expect(created.body).toMatchObject({ ok: true, intent: 'create' })
    expect(String(created.body.token).startsWith(BOT_TOKEN_PREFIX)).toBe(true)
  })

  test('the bot-members gate applies to managers', async () => {
    expect(
      await post(
        { intent: 'create', name: 'Reports', role: 'contributor' },
        '',
      ),
    ).toEqual({
      status: 403,
      body: { ok: false, code: 'feature-not-available', intent: 'create' },
    })
  })

  test('a contributor gets nothing', async () => {
    sqlite
      .prepare("UPDATE project_share_defaults SET role = 'contributor'")
      .run()
    expect(
      await post({ intent: 'create', name: 'Reports', role: 'contributor' }),
    ).toEqual({
      status: 403,
      body: { ok: false, code: 'forbidden', intent: 'create' },
    })
  })
})
