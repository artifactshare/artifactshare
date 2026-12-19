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
  createWorkspaceBot,
  listProjectBots,
  listWorkspaceBots,
  reissueWorkspaceBotCredential,
  stopWorkspaceBot,
} from './bot-members.server'
import { deleteProjectContainer } from '~/modules/organize'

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
import {
  settingsAdminGate,
  settingsAdminMiddleware,
} from '~/routes/_protected/settings/+lib/settings-admin.server'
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

function auditRows(type: string) {
  return sqlite
    .prepare(
      `SELECT type, subject_id, payload FROM activities WHERE type = ? ORDER BY created_at`,
    )
    .all(type) as Array<{
    type: string
    subject_id: string
    payload: string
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
      if (change !== 'placement') {
        // Managers of the project may create bots in it, so the actor has to
        // lose that role as well to be left with no authority at all.
        seedUser(sqlite, 'builder')
        sqlite
          .prepare(
            "UPDATE artifact_containers SET created_by_id = 'builder' WHERE id = 'private'",
          )
          .run()
      }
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
            "SELECT count(*) AS n FROM activities WHERE type = 'bot.create'",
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
    const payload = JSON.parse(audits[0]!.payload)
    expect(payload).toEqual({
      name: 'Deploy bot',
      project_id: 'proj1',
      project_name: 'Project proj1',
      role: 'contributor',
    })
    // No token, hash, or generated email in the audit detail.
    expect(audits[0]!.payload).not.toContain(result.token)
    expect(audits[0]!.payload).not.toContain(result.email)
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

  function seedActiveBots(count: number) {
    const insert = sqlite.prepare(
      `INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id, kind)
       VALUES (?, ?, 1, ?, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'ws1', 'bot')`,
    )
    for (let i = 0; i < count; i++)
      insert.run(
        `seeded-bot-${i}`,
        `seeded-bot-${i}@example.com`,
        `Seeded ${i}`,
      )
  }

  test.each([
    { plan: 'free', businessBotLimit: false, limit: 1 },
    { plan: 'plus', businessBotLimit: false, limit: 10 },
    { plan: 'team', businessBotLimit: false, limit: 10 },
    { plan: 'free', businessBotLimit: true, limit: 10_000 },
  ])(
    '$plan with business-bot-limit $businessBotLimit allows $limit active bots',
    async ({ plan, businessBotLimit, limit }) => {
      sqlite
        .prepare(`UPDATE workspaces SET plan = ? WHERE id = 'ws1'`)
        .run(plan)
      seedProject('proj1')
      seedActiveBots(limit - 1)
      const last = await createWorkspaceBot(db, ADMIN, {
        name: 'Last',
        projectId: 'proj1',
        businessBotLimit,
      })
      expect(last.kind).toBe('ok')
      const over = await createWorkspaceBot(db, ADMIN, {
        name: 'Over',
        projectId: 'proj1',
        businessBotLimit,
      })
      expect(over.kind).toBe('bot-limit-reached')
    },
  )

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

  test('duplicate active bot name reports bot-name-taken', async () => {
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
    expect(second.kind).toBe('bot-name-taken')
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
  test('reports status, projects with roles, and auth-refresh time', async () => {
    seedProject('proj1')
    const created = await createWorkspaceBot(db, ADMIN, {
      name: 'Bot',
      projectId: 'proj1',
    })
    expect(created.kind).toBe('ok')
    if (created.kind !== 'ok') return
    const [bot] = await listWorkspaceBots(db, ADMIN)
    expect(bot).toMatchObject({
      id: created.botUserId,
      name: 'Bot',
      email: created.email,
      botStoppedAt: null,
      credentialLive: true,
      projectRoles: [
        {
          id: 'proj1',
          name: 'Project proj1',
          role: 'contributor',
          archived: false,
        },
      ],
    })

    // Expired credential → credentialLive false, bot still listed.
    sqlite
      .prepare(
        `UPDATE cli_refresh_credentials SET expires_at = '2020-01-01T00:00:00.000Z'`,
      )
      .run()
    const [expired] = await listWorkspaceBots(db, ADMIN)
    expect(expired!.credentialLive).toBe(false)
    expect(expired!.botStoppedAt).toBeNull()

    await stopWorkspaceBot(db, ADMIN, created.botUserId)
    const [stopped] = await listWorkspaceBots(db, ADMIN)
    expect(stopped!.botStoppedAt).not.toBeNull()
  })
})

describe("a bot's project roles", () => {
  async function addRole(
    projectId: string,
    email: string,
    role: 'viewer' | 'contributor',
  ) {
    const { saveProjectShareDefaults } = await import('~/modules/organize')
    return saveProjectShareDefaults(db, 'ws1', projectId, ADMIN, {
      addEntries: [{ email, role }],
    })
  }

  test('a Can post role in another project follows an open CLI session, and removing it revokes only posting', async () => {
    seedProject('a')
    seedProject('b', { visibility: 'private' })
    const created = await createWorkspaceBot(db, ADMIN, {
      name: 'Reports',
      projectId: 'a',
    })
    if (created.kind !== 'ok') throw new Error(created.kind)
    const { refreshCliSession } =
      await import('~/services/cli/cli-refresh-credentials.server')
    const { resolveCliAuthorityBySessionToken } =
      await import('~/services/cli/cli-authority.server')
    const { isAgentPublishableDestination } = await import('~/modules/access')
    const { removeBotProjectRole } = await import('./bot-project-roles.server')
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
    expect(await isAgentPublishableDestination(db, user, authority, 'b')).toBe(
      false,
    )
    expect(await addRole('b', created.email, 'contributor')).toBe('ok')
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
    expect(
      await removeBotProjectRole(db, ADMIN, {
        botUserId: created.botUserId,
        projectId: 'b',
      }),
    ).toEqual({ kind: 'ok' })
    expect(await isAgentPublishableDestination(db, user, authority, 'b')).toBe(
      false,
    )
    expect(await isAgentPublishableDestination(db, user, authority, 'a')).toBe(
      true,
    )
    expect(
      await resolveCliAuthorityBySessionToken(session.sessionToken),
    ).toMatchObject({ approvedProjects: [{ id: 'a' }] })
    expect(JSON.parse(auditRows('bot.project.remove')[0]!.payload)).toEqual({
      name: 'Reports',
      project_id: 'b',
      project_name: 'Project b',
      role: 'contributor',
    })
  })

  test.each([
    'non-admin',
    'demoted',
    'unknown-bot',
    'no-role',
    'foreign-project',
  ] as const)(
    'removing a role refuses %s and writes no audit',
    async (mode) => {
      seedProject('a')
      seedProject('b', { visibility: 'private' })
      const created = await createWorkspaceBot(db, ADMIN, {
        name: 'Reports',
        projectId: 'a',
      })
      if (created.kind !== 'ok') throw new Error(created.kind)
      if (mode !== 'no-role' && mode !== 'foreign-project')
        expect(await addRole('b', created.email, 'contributor')).toBe('ok')
      if (mode === 'foreign-project') {
        sqlite.exec(
          "INSERT INTO workspaces (id,name,created_at) VALUES ('ws2','Other','2026-01-01')",
        )
        sqlite
          .prepare(
            "UPDATE artifact_containers SET workspace_id = 'ws2' WHERE id = 'b'",
          )
          .run()
      }
      if (mode === 'non-admin' || mode === 'demoted') {
        // The project's own manager may remove a bot from it, so the actor
        // has to lose that role as well to be left with no authority.
        seedUser(sqlite, 'builder')
        sqlite
          .prepare(
            "UPDATE artifact_containers SET created_by_id = 'builder' WHERE id = 'b'",
          )
          .run()
      }
      if (mode === 'non-admin')
        sqlite
          .prepare(
            "UPDATE workspace_members SET role = 'member' WHERE user_id = 'admin1'",
          )
          .run()
      if (mode === 'demoted')
        d1BatchHook.callback = () => {
          d1BatchHook.callback = null
          sqlite
            .prepare(
              "UPDATE workspace_members SET role = 'member' WHERE user_id = 'admin1'",
            )
            .run()
        }
      const { removeBotProjectRole } =
        await import('./bot-project-roles.server')
      const result = await removeBotProjectRole(db, ADMIN, {
        botUserId: mode === 'unknown-bot' ? 'missing' : created.botUserId,
        projectId: 'b',
      })
      expect(result.kind).toBe(
        mode === 'non-admin' || mode === 'demoted' ? 'forbidden' : 'not-found',
      )
      expect(
        await db
          .selectFrom('project_share_defaults')
          .select('project_container_id')
          .where('email', '=', created.email)
          .orderBy('project_container_id')
          .execute(),
      ).toEqual(
        mode === 'no-role' || mode === 'foreign-project'
          ? [{ project_container_id: 'a' }]
          : [{ project_container_id: 'a' }, { project_container_id: 'b' }],
      )
      expect(auditRows('bot.project.remove')).toHaveLength(0)
    },
  )
})

test('deleting the project a bot was created for is blocked while live and allowed after stop', async () => {
  seedProject('a')
  const created = await createWorkspaceBot(db, ADMIN, {
    name: 'Reports',
    projectId: 'a',
  })
  if (created.kind !== 'ok') throw new Error(created.kind)
  expect(await deleteProjectContainer(db, 'ws1', 'a', ADMIN)).toEqual({
    kind: 'has-agent-credentials',
    holderName: 'Reports',
  })
  await stopWorkspaceBot(db, ADMIN, created.botUserId)
  expect(await deleteProjectContainer(db, 'ws1', 'a', ADMIN)).toBe('ok')
})

test('the real settings route removes a bot from a project', async () => {
  seedProject('a')
  seedProject('b', { visibility: 'private' })
  const created = await createWorkspaceBot(db, ADMIN, {
    name: 'Reports',
    projectId: 'a',
  })
  if (created.kind !== 'ok') throw new Error(created.kind)
  const { saveProjectShareDefaults } = await import('~/modules/organize')
  expect(
    await saveProjectShareDefaults(db, 'ws1', 'b', ADMIN, {
      addEntries: [{ email: created.email, role: 'contributor' }],
    }),
  ).toBe('ok')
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
      intent: 'remove-project',
      botUserId: created.botUserId,
      projectId: 'b',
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
  const response = await handler(request, context)
  expect(response.status).toBe(200)
  if (!response.body) throw new Error('Missing action result')
  const result = await UNSAFE_decodeViaTurboStream(response.body, globalThis)
  expect(result.value).toEqual({
    data: { ok: true, code: 'ok', intent: 'remove-project' },
  })
  expect(
    (await listWorkspaceBots(db, ADMIN))[0]!.projectRoles.map(
      (project) => project.id,
    ),
  ).toEqual(['a'])
})

describe('creating a bot from the Settings form', () => {
  async function submit(fields: Record<string, string>, flags = 'bot-members') {
    const { env } = await import('cloudflare:workers')
    Object.assign(env, { DEV_FLAGS: flags })
    const form = new FormData()
    form.set('intent', 'create')
    for (const [key, value] of Object.entries(fields)) form.set(key, value)
    const request = new Request('https://example.test/settings/bots', {
      method: 'POST',
      body: form,
    })
    const context = createRequestContext(request)
    context.set(userContext, {
      ...ADMIN,
      kind: 'human',
      hd: null,
      msTenantId: null,
      name: null,
      image: null,
      locale: null,
    })
    context.set(settingsAdminGate, 'allowed')
    const result = (await botsAction({
      request,
      context,
      params: {},
      pattern: '/settings/bots',
      url: new URL(request.url),
    } as Parameters<typeof botsAction>[0])) as unknown as {
      data: Record<string, unknown>
      init: { status?: number } | null
    }
    return { status: result.init?.status, body: result.data }
  }

  const fieldError = (field: string, message: string) => ({
    intent: 'create',
    result: expect.objectContaining({
      error: expect.objectContaining({ fieldErrors: { [field]: [message] } }),
    }),
  })

  beforeEach(() => seedProject('proj1'))

  test('a blank name is refused on the name field and creates nothing', async () => {
    expect(await submit({ name: '   ', projectId: 'proj1' })).toEqual({
      status: 400,
      body: fieldError('name', 'team.bots.add.nameRequired'),
    })
    expect(await listWorkspaceBots(db, ADMIN)).toEqual([])
  })

  test('the stored name comes back with the one-time token', async () => {
    const created = await submit({ name: '  Reports ', projectId: 'proj1' })
    expect(created).toMatchObject({
      status: 200,
      body: { ok: true, code: 'ok', intent: 'create', name: 'Reports' },
    })
    expect(String(created.body.token).startsWith(BOT_TOKEN_PREFIX)).toBe(true)
    expect((await listWorkspaceBots(db, ADMIN)).map((bot) => bot.name)).toEqual(
      ['Reports'],
    )
  })

  test('a retry with the same form key names the bot it made and shows no token', async () => {
    const key = '4f9a7c2e-1b3d-4e5f-8a6b-7c8d9e0f1a2b'
    const first = await submit({
      name: 'Reports',
      projectId: 'proj1',
      idempotencyKey: key,
    })
    const retry = await submit({
      name: 'Reports',
      projectId: 'proj1',
      idempotencyKey: key,
    })
    expect(retry).toEqual({
      status: 200,
      body: {
        ok: true,
        code: 'already-created',
        intent: 'create',
        botUserId: first.body.botUserId,
        name: 'Reports',
        email: first.body.email,
        projects: [{ name: expect.any(String), role: 'contributor' }],
      },
    })
    expect((await listWorkspaceBots(db, ADMIN)).map((bot) => bot.name)).toEqual(
      ['Reports'],
    )
  })

  test('a name an active bot already uses is refused on the name field', async () => {
    sqlite.prepare(`UPDATE workspaces SET plan = 'team' WHERE id = 'ws1'`).run()
    await submit({ name: 'Reports', projectId: 'proj1' })
    expect(await submit({ name: 'Reports', projectId: 'proj1' })).toEqual({
      status: 409,
      body: fieldError('name', 'team.bots.error.bot-name-taken'),
    })
  })

  test('a project that cannot take the bot is refused on the project field', async () => {
    seedProject('old', { archived: true })
    expect(await submit({ name: 'Reports', projectId: 'old' })).toEqual({
      status: 400,
      body: fieldError('projectId', 'team.bots.error.bot-destination-invalid'),
    })
  })

  test('the bot limit and a closed feature are refusals for the whole form', async () => {
    await submit({ name: 'Reports', projectId: 'proj1' })
    expect(await submit({ name: 'Digest', projectId: 'proj1' })).toEqual({
      status: 409,
      body: { ok: false, code: 'bot-limit-reached', intent: 'create' },
    })
    expect(await submit({ name: 'Digest', projectId: 'proj1' }, '')).toEqual({
      status: 403,
      body: { ok: false, code: 'feature-not-available', intent: 'create' },
    })
  })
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
    const result = await createWorkspaceBot(db, MANAGER, {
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
    const audits = sqlite
      .prepare(
        "SELECT actor_user_id, subject_id, payload FROM activities WHERE type = 'bot.create'",
      )
      .all() as {
      actor_user_id: string
      subject_id: string
      payload: string
    }[]
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({
      actor_user_id: 'mgr',
      subject_id: bot.botUserId,
    })
    expect(JSON.parse(audits[0]!.payload)).toMatchObject({
      project_id: 'proj1',
      role: 'contributor',
    })
  })

  test('a read-only bot holds Can view and posts nowhere', async () => {
    const bot = await issue('viewer')
    expect(rolesOf(bot.email)).toEqual([{ project: 'proj1', role: 'viewer' }])
  })

  test('the bots table names whoever created each bot as its owner', async () => {
    const bot = await issue()
    const adminBot = await createWorkspaceBot(db, ADMIN, {
      name: 'Admin bot',
      projectId: 'proj1',
    })
    if (adminBot.kind !== 'ok') throw new Error(adminBot.kind)
    const rows = await listWorkspaceBots(db, ADMIN)
    expect(rows.find((row) => row.id === bot.botUserId)!.ownership).toEqual({
      state: 'owned',
      owner: { id: 'mgr', name: 'User mgr', email: 'mgr@example.com' },
    })
    expect(
      rows.find((row) => row.id === adminBot.botUserId)!.ownership,
    ).toEqual({
      state: 'owned',
      owner: { id: 'admin1', name: 'User admin1', email: 'admin1@example.com' },
    })
  })

  test('the project lists every bot that holds a role in it, and only to its managers', async () => {
    const mine = await issue()
    const adminBot = await createWorkspaceBot(db, ADMIN, {
      name: 'Admin bot',
      projectId: 'proj1',
    })
    if (adminBot.kind !== 'ok') throw new Error(adminBot.kind)
    const listed = await listProjectBots(db, MANAGER, 'proj1')
    expect(listed?.map((bot) => bot.id).sort()).toEqual(
      [mine.botUserId, adminBot.botUserId].sort(),
    )
    expect(await listProjectBots(db, MANAGER, 'proj2')).toBeNull()
  })

  test('the manager sees its own bot as controllable and the admin bot as not', async () => {
    const mine = await issue()
    const adminBot = await createWorkspaceBot(db, ADMIN, {
      name: 'Admin bot',
      projectId: 'proj1',
    })
    if (adminBot.kind !== 'ok') throw new Error(adminBot.kind)
    const listed = (await listProjectBots(db, MANAGER, 'proj1'))!
    expect(
      Object.fromEntries(listed.map((bot) => [bot.id, bot.viewerCanControl])),
    ).toEqual({
      [mine.botUserId]: true,
      [adminBot.botUserId]: false,
    })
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
      const result = await createWorkspaceBot(db, MANAGER, {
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
    const second = await createWorkspaceBot(db, MANAGER, {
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
    const result = await createWorkspaceBot(db, MANAGER, {
      name: 'Reports',
      projectId: 'proj1',
      role: 'contributor',
    })
    expect(result.kind).toBe('forbidden')
    expect(botCount()).toEqual({ n: 0 })
  })

  test('the owner reissues and stops the bot even after losing the project role', async () => {
    const bot = await issue()
    expect(
      (await reissueWorkspaceBotCredential(db, MANAGER, bot.botUserId)).kind,
    ).toBe('ok')
    setManagerRole('contributor')
    expect(await listProjectBots(db, MANAGER, 'proj1')).toBeNull()
    expect(
      (await reissueWorkspaceBotCredential(db, MANAGER, bot.botUserId)).kind,
    ).toBe('ok')
    expect(await stopWorkspaceBot(db, MANAGER, bot.botUserId)).toEqual({
      kind: 'ok',
    })
    expect(auditRows('bot.stop')).toHaveLength(1)
  })

  test('an owner who left the workspace controls nothing', async () => {
    const bot = await issue()
    sqlite
      .prepare(
        "UPDATE workspace_members SET status = 'removed' WHERE user_id = 'mgr'",
      )
      .run()
    expect(
      await reissueWorkspaceBotCredential(db, MANAGER, bot.botUserId),
    ).toEqual({
      kind: 'forbidden',
    })
    expect(await stopWorkspaceBot(db, MANAGER, bot.botUserId)).toEqual({
      kind: 'forbidden',
    })
    expect((await listWorkspaceBots(db, ADMIN))[0]!.ownership).toMatchObject({
      state: 'owner-left',
      autoStopAt: null,
    })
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
    ).toEqual({
      kind: 'forbidden',
    })
    expect(await stopWorkspaceBot(db, MANAGER, adminBot.botUserId)).toEqual({
      kind: 'forbidden',
    })
  })

  test('the owner keeps control once an admin gives the bot another project', async () => {
    const bot = await issue()
    const { saveProjectShareDefaults } = await import('~/modules/organize')
    expect(
      await saveProjectShareDefaults(db, 'ws1', 'proj2', ADMIN, {
        addEntries: [{ email: bot.email, role: 'contributor' }],
      }),
    ).toBe('ok')
    expect(
      (await reissueWorkspaceBotCredential(db, MANAGER, bot.botUserId)).kind,
    ).toBe('ok')
    expect(await stopWorkspaceBot(db, MANAGER, bot.botUserId)).toEqual({
      kind: 'ok',
    })
  })

  test('the owner may hand the bot over, and the handover moves that right', async () => {
    const bot = await issue()
    seedAdmin('mgr2', 'member')
    grantRole('proj1', 'mgr2@example.com', 'manager')
    const other = { id: 'mgr2', workspaceId: 'ws1' }
    const { transferBotOwnership, viewerControlsBot } =
      await import('./bot-owners.server')
    expect(await viewerControlsBot(db, MANAGER, bot.botUserId)).toBe(true)
    expect(await viewerControlsBot(db, other, bot.botUserId)).toBe(false)
    expect(await viewerControlsBot(db, ADMIN, bot.botUserId)).toBe(true)

    expect(
      await transferBotOwnership(db, MANAGER, {
        botUserId: bot.botUserId,
        ownerUserId: 'mgr2',
      }),
    ).toEqual({ kind: 'ok' })
    expect(await viewerControlsBot(db, MANAGER, bot.botUserId)).toBe(false)
    expect(await viewerControlsBot(db, other, bot.botUserId)).toBe(true)
    expect((await listWorkspaceBots(db, ADMIN))[0]!.ownership).toMatchObject({
      state: 'owned',
      owner: { id: 'mgr2' },
    })
  })

  test('a manager who does not own the bot cannot hand it over', async () => {
    const bot = await issue()
    seedAdmin('mgr2', 'member')
    grantRole('proj1', 'mgr2@example.com', 'manager')
    const { transferBotOwnership, viewerControlsBot } =
      await import('./bot-owners.server')
    expect(
      await transferBotOwnership(
        db,
        { id: 'mgr2', workspaceId: 'ws1' },
        { botUserId: bot.botUserId, ownerUserId: 'mgr2' },
      ),
    ).toEqual({ kind: 'forbidden' })
    expect(await viewerControlsBot(db, MANAGER, bot.botUserId)).toBe(true)
  })

  test('a manager of the project who does not own the bot removes it from the project only', async () => {
    const bot = await issue()
    seedAdmin('mgr2', 'member')
    grantRole('proj1', 'mgr2@example.com', 'manager')
    const other = { id: 'mgr2', workspaceId: 'ws1' }
    expect(
      await reissueWorkspaceBotCredential(db, other, bot.botUserId),
    ).toEqual({
      kind: 'forbidden',
    })
    expect(await stopWorkspaceBot(db, other, bot.botUserId)).toEqual({
      kind: 'forbidden',
    })
    const { removeBotProjectRole } = await import('./bot-project-roles.server')
    expect(
      await removeBotProjectRole(db, other, {
        botUserId: bot.botUserId,
        projectId: 'proj1',
      }),
    ).toEqual({ kind: 'ok' })
    expect(rolesOf(bot.email)).toEqual([])
  })
})

describe('project bots action', () => {
  async function post(body: Record<string, unknown>, flags = 'bot-members') {
    return send(
      new Request('https://example.test/projects/proj1/bots', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      }),
      flags,
    )
  }

  async function create(fields: Record<string, string>, flags = 'bot-members') {
    const form = new FormData()
    form.set('intent', 'create')
    for (const [key, value] of Object.entries(fields)) form.set(key, value)
    return send(
      new Request('https://example.test/projects/proj1/bots', {
        method: 'POST',
        body: form,
      }),
      flags,
    )
  }

  async function send(request: Request, flags: string) {
    const { env } = await import('cloudflare:workers')
    Object.assign(env, { DEV_FLAGS: flags })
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
    const created = await create({ name: 'Reports', role: 'contributor' })
    expect(created.status).toBe(200)
    expect(created.body).toMatchObject({
      ok: true,
      intent: 'create',
      name: 'Reports',
    })
    expect(String(created.body.token).startsWith(BOT_TOKEN_PREFIX)).toBe(true)
  })

  test('a blank name or an unknown role is refused on its own field', async () => {
    expect(await create({ name: ' ', role: 'contributor' })).toMatchObject({
      status: 400,
      body: {
        intent: 'create',
        result: {
          error: { fieldErrors: { name: ['team.bots.add.nameRequired'] } },
        },
      },
    })
    expect(await create({ name: 'Reports', role: 'manager' })).toMatchObject({
      status: 400,
      body: {
        intent: 'create',
        result: {
          error: {
            fieldErrors: { role: ['project.bots.error.bot-role-invalid'] },
          },
        },
      },
    })
    expect(await listWorkspaceBots(db, ADMIN)).toEqual([])
  })

  test('a name another active bot uses is refused on the name field', async () => {
    await create({ name: 'Reports', role: 'contributor' })
    expect(await create({ name: 'Reports', role: 'viewer' })).toMatchObject({
      status: 409,
      body: {
        intent: 'create',
        result: {
          error: { fieldErrors: { name: ['team.bots.error.bot-name-taken'] } },
        },
      },
    })
  })

  test('a project with no room left is a refusal for the whole form', async () => {
    const insert = sqlite.prepare(
      `INSERT INTO project_share_defaults (id, project_container_id, email, role, created_at, updated_at)
       VALUES (?, 'proj1', ?, 'viewer', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    for (let i = 1; i < 50; i++) insert.run(`g${i}`, `g${i}@example.com`)
    expect(await create({ name: 'Reports', role: 'contributor' })).toEqual({
      status: 400,
      body: { ok: false, code: 'bot-destination-invalid', intent: 'create' },
    })
  })

  test('a create sent as JSON is no longer read', async () => {
    expect(
      await post({ intent: 'create', name: 'Reports', role: 'contributor' }),
    ).toEqual({
      status: 400,
      body: { ok: false, code: 'invalid-body', intent: 'create' },
    })
  })

  test('the bot-members gate applies to managers', async () => {
    expect(await create({ name: 'Reports', role: 'contributor' }, '')).toEqual({
      status: 403,
      body: { ok: false, code: 'feature-not-available', intent: 'create' },
    })
  })

  test('the owner hands the bot over from the project page', async () => {
    const created = await create({ name: 'Reports', role: 'contributor' })
    const botUserId = String(created.body.botUserId)
    seedAdmin('mgr2', 'member')
    expect(
      await post({ intent: 'transfer-owner', botUserId, ownerUserId: 'mgr2' }),
    ).toEqual({
      status: 200,
      body: { ok: true, code: 'ok', intent: 'transfer-owner' },
    })
    expect((await listWorkspaceBots(db, ADMIN))[0]!.ownership).toMatchObject({
      state: 'owned',
      owner: { id: 'mgr2' },
    })
    expect(
      await post({ intent: 'transfer-owner', botUserId, ownerUserId: 'mgr' }),
    ).toEqual({
      status: 403,
      body: { ok: false, code: 'forbidden', intent: 'transfer-owner' },
    })
  })

  test('a handover to someone outside the workspace is refused', async () => {
    const created = await create({ name: 'Reports', role: 'contributor' })
    expect(
      await post({
        intent: 'transfer-owner',
        botUserId: String(created.body.botUserId),
        ownerUserId: 'nobody',
      }),
    ).toEqual({
      status: 400,
      body: { ok: false, code: 'bot-owner-invalid', intent: 'transfer-owner' },
    })
  })

  test('a contributor gets nothing', async () => {
    sqlite
      .prepare("UPDATE project_share_defaults SET role = 'contributor'")
      .run()
    expect(await create({ name: 'Reports', role: 'contributor' })).toEqual({
      status: 403,
      body: { ok: false, code: 'forbidden', intent: 'create' },
    })
  })
})
