import type { DatabaseSync } from 'node:sqlite'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { seedUser, seedWorkspace } from '~/test/db-seed-fixture'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'

vi.mock('cloudflare:workers', () => ({ env: {} }))

const { createWorkspaceBot, listWorkspaceBots } =
  await import('./bot-members.server')
const { runBotInventory } = await import('./bot-inventory.server')

const DAY_MS = 24 * 60 * 60 * 1000
const ORIGIN = 'https://artifactshare.com'
const ADMIN = { id: 'owner1', workspaceId: 'ws1' }

type Sent = { to: string; subject: string; text: string }

let sqlite: DatabaseSync
let db: Kysely<DB>
let sent: Sent[]

function daysFromNow(days: number) {
  return new Date(Date.now() + days * DAY_MS)
}

function seedMember(id: string, role: 'owner' | 'admin' | 'member') {
  seedUser(sqlite, id)
  sqlite
    .prepare(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
       VALUES ('ws1', ?, ?, 'active', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    .run(id, role)
}

function seedProject(id: string) {
  sqlite
    .prepare(
      `INSERT INTO artifact_containers (
         id, workspace_id, kind, owner_user_id, created_by_id, name,
         archived_at, created_at, updated_at, base_visibility
       ) VALUES (?, 'ws1', 'project', NULL, 'owner1', ?, NULL,
         '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'workspace')`,
    )
    .run(id, `Project ${id}`)
}

async function createBot(
  name: string,
  creator = 'owner1',
  projectId = 'p1',
  alsoIn: string[] = [],
) {
  const result = await createWorkspaceBot(
    db,
    { id: creator, workspaceId: 'ws1' },
    { name, projectId },
  )
  if (result.kind !== 'ok') throw new Error(`create failed: ${result.kind}`)
  const { saveProjectShareDefaults } = await import('~/modules/organize')
  for (const id of alsoIn) {
    const saved = await saveProjectShareDefaults(
      db,
      'ws1',
      id,
      { id: creator, email: `${creator}@example.com`, emailVerified: true },
      { addEntries: [{ email: result.email, role: 'contributor' }] },
    )
    if (saved !== 'ok') throw new Error(`grant failed: ${saved}`)
  }
  return result.botUserId
}

function run(at: Date) {
  return runBotInventory(db, {
    now: at,
    origin: ORIGIN,
    sendEmail: async (message) => {
      sent.push(message)
    },
  })
}

function botState(botUserId: string) {
  return sqlite
    .prepare(
      `SELECT u.bot_stopped_at AS stoppedAt, m.status AS membership,
         (SELECT count(*) FROM cli_refresh_credentials c
          WHERE c.user_id = u.id AND c.revoked_at IS NULL) AS liveCredentials
       FROM users u JOIN workspace_members m ON m.user_id = u.id
       WHERE u.id = ?`,
    )
    .get(botUserId) as {
    stoppedAt: string | null
    membership: string
    liveCredentials: number
  }
}

function stopAudits(botUserId: string) {
  return sqlite
    .prepare(
      `SELECT actor_user_id AS actor, payload FROM activities
       WHERE type = 'bot.stop' AND subject_id = ?`,
    )
    .all(botUserId) as Array<{ actor: string | null; payload: string }>
}

function recordUse(botUserId: string, at: Date) {
  sqlite
    .prepare(
      `INSERT INTO bot_inventory (bot_user_id, last_used_at) VALUES (?, ?)
       ON CONFLICT (bot_user_id) DO UPDATE SET last_used_at = excluded.last_used_at`,
    )
    .run(botUserId, at.toISOString())
}

beforeEach(() => {
  const created = createMigratedInMemoryDb()
  sqlite = created.sqlite
  db = created.db
  sent = []
  seedWorkspace(sqlite)
  sqlite.prepare("UPDATE workspaces SET plan = 'team' WHERE id = 'ws1'").run()
  seedMember('owner1', 'owner')
  seedMember('admin2', 'admin')
  seedMember('member3', 'member')
  seedProject('p1')
  seedProject('p2')
})

afterEach(async () => {
  await db.destroy()
})

describe('unused bots', () => {
  test('tells every workspace admin once when a bot goes 90 days unused', async () => {
    const bot = await createBot('Nightly report')

    await run(daysFromNow(89))
    expect(sent).toEqual([])

    await run(daysFromNow(91))
    expect(sent.map((m) => m.to).sort()).toEqual([
      'admin2@example.com',
      'owner1@example.com',
    ])
    expect(sent[0]!.subject).toContain('Nightly report')
    expect(sent[0]!.text).toContain(`${ORIGIN}/settings/bots`)
    expect(botState(bot).stoppedAt).toBeNull()

    sent = []
    await run(daysFromNow(92))
    expect(sent).toEqual([])
  })

  test('stops the bot 30 days after the notice, the way an admin stop does', async () => {
    const bot = await createBot('Nightly report')
    await run(daysFromNow(91))
    sent = []

    await run(daysFromNow(120))
    expect(botState(bot).stoppedAt).toBeNull()

    await run(daysFromNow(122))
    expect(botState(bot)).toMatchObject({
      membership: 'removed',
      liveCredentials: 0,
    })
    expect(botState(bot).stoppedAt).not.toBeNull()
    expect(stopAudits(bot)).toEqual([
      {
        actor: null,
        payload: JSON.stringify({
          name: 'Nightly report',
          reason: 'unused',
        }),
      },
    ])
    expect(sent.map((m) => m.to).sort()).toEqual([
      'admin2@example.com',
      'owner1@example.com',
    ])

    sent = []
    await run(daysFromNow(130))
    expect(sent).toEqual([])
    expect(stopAudits(bot)).toHaveLength(1)
  })

  test('a bot used after the notice keeps running and is noticed again only after another 90 days', async () => {
    const bot = await createBot('Nightly report')
    await run(daysFromNow(91))
    recordUse(bot, daysFromNow(95))
    sent = []

    await run(daysFromNow(122))
    expect(botState(bot).stoppedAt).toBeNull()
    expect(sent).toEqual([])

    await run(daysFromNow(186))
    expect(sent).toHaveLength(2)
    expect(botState(bot).stoppedAt).toBeNull()
  })

  test('a notice that reached no admin is not recorded, so the next run tries again', async () => {
    await createBot('Nightly report')
    await runBotInventory(db, {
      now: daysFromNow(91),
      origin: ORIGIN,
      sendEmail: async () => {
        throw new Error('mail down')
      },
    })

    await run(daysFromNow(92))
    expect(sent).toHaveLength(2)
  })

  test('stopped bots are left alone', async () => {
    const bot = await createBot('Old bot')
    sqlite
      .prepare('UPDATE users SET bot_stopped_at = ? WHERE id = ?')
      .run(new Date().toISOString(), bot)

    await run(daysFromNow(200))
    expect(sent).toEqual([])
    expect(stopAudits(bot)).toEqual([])
  })

  test('the bots table shows when each bot was last used and when it stops', async () => {
    const bot = await createBot('Nightly report')
    const used = daysFromNow(-1).toISOString()
    recordUse(bot, new Date(used))

    expect(await listWorkspaceBots(db, ADMIN)).toMatchObject([
      { id: bot, lastUsedAt: used, autoStopAt: null },
    ])

    const noticeAt = daysFromNow(91)
    await run(noticeAt)
    const [row] = await listWorkspaceBots(db, ADMIN)
    expect(row!.lastUsedAt).toBe(used)
    expect(Date.parse(row!.autoStopAt!)).toBe(noticeAt.getTime() + 30 * DAY_MS)
  })
})

describe('orphaned bots', () => {
  function removeMember(id: string) {
    sqlite
      .prepare(
        "UPDATE workspace_members SET status = 'removed', removed_at = ? WHERE user_id = ?",
      )
      .run(new Date().toISOString(), id)
  }

  test('tells the remaining admins once when the bot loses its owner', async () => {
    const bot = await createBot('Release notes', 'admin2')
    await run(daysFromNow(1))
    expect(sent).toEqual([])

    removeMember('admin2')
    await run(daysFromNow(1))
    expect(sent.map((m) => m.to)).toEqual(['owner1@example.com'])
    expect(sent[0]!.subject).toContain('Release notes')
    expect(sent[0]!.text).toContain('admin2@example.com')
    expect(botState(bot).stoppedAt).toBeNull()

    sent = []
    await run(daysFromNow(2))
    expect(sent).toEqual([])
  })

  test('stops the bot 30 days after the notice when nobody takes it over', async () => {
    const bot = await createBot('Release notes', 'admin2')
    removeMember('admin2')
    await run(daysFromNow(1))
    expect(sent).toHaveLength(1)
    sent = []

    await run(daysFromNow(30))
    expect(botState(bot).stoppedAt).toBeNull()
    expect(sent).toEqual([])

    await run(daysFromNow(32))
    expect(botState(bot).stoppedAt).not.toBeNull()
    expect(stopAudits(bot)).toEqual([
      {
        actor: null,
        payload: JSON.stringify({
          name: 'Release notes',
          reason: 'owner-left',
        }),
      },
    ])
    expect(sent.map((m) => m.to)).toEqual(['owner1@example.com'])
  })

  test('a new owner keeps the bot and arms the notice again', async () => {
    const bot = await createBot('Release notes', 'admin2')
    removeMember('admin2')
    await run(daysFromNow(1))
    expect(sent).toHaveLength(1)
    sent = []

    const { transferBotOwnership } = await import('./bot-owners.server')
    expect(
      await transferBotOwnership(db, ADMIN, {
        botUserId: bot,
        ownerUserId: 'owner1',
      }),
    ).toEqual({ kind: 'ok' })

    await run(daysFromNow(32))
    expect(botState(bot).stoppedAt).toBeNull()
    expect(sent).toEqual([])

    seedMember('admin3', 'admin')
    removeMember('owner1')
    await run(daysFromNow(33))
    expect(sent.map((m) => m.to)).toEqual(['admin3@example.com'])
    expect(sent[0]!.text).toContain('owner1@example.com')
  })

  test('tells the admins about a bot whose owner row never named anyone', async () => {
    const bot = await createBot('Release notes', 'admin2')
    sqlite
      .prepare(
        'UPDATE bot_owners SET owner_user_id = NULL WHERE bot_user_id = ?',
      )
      .run(bot)
    await run(daysFromNow(1))
    expect(sent.map((m) => m.to).sort()).toEqual([
      'admin2@example.com',
      'owner1@example.com',
    ])
    expect(sent[0]!.text).toContain('nobody responsible')
  })

  test('stops a bot once every project it holds a role in is archived', async () => {
    const bot = await createBot('Digest', 'owner1', 'p1', ['p2'])
    const archive = (id: string) =>
      sqlite
        .prepare('UPDATE artifact_containers SET archived_at = ? WHERE id = ?')
        .run(new Date().toISOString(), id)

    archive('p1')
    await run(daysFromNow(1))
    expect(botState(bot).stoppedAt).toBeNull()
    expect(sent).toEqual([])

    archive('p2')
    await run(daysFromNow(1))
    expect(botState(bot).stoppedAt).not.toBeNull()
    expect(stopAudits(bot)).toEqual([
      {
        actor: null,
        payload: JSON.stringify({
          name: 'Digest',
          reason: 'destinations-archived',
        }),
      },
    ])
    expect(sent.map((m) => m.to).sort()).toEqual([
      'admin2@example.com',
      'owner1@example.com',
    ])
  })
})
