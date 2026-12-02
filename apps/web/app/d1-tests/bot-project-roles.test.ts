import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createTestHarness, unstable_splitSqlQuery } from 'wrangler'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({
  env: {
    get DB() {
      return database
    },
    BUCKET: {
      delete: async () => {},
      get: async () => null,
      put: async () => {},
      list: async () => ({ objects: [], truncated: false }),
    },
    ['BETTER_AUTH_' + 'SECRET']: 'd1-test-secret-with-enough-entropy',
  },
}))

import { createDb } from '../services/db.server'
import { uploadShareable } from '../modules/publish'
import type { CliAuthority } from '~/lib/cli-authority-policy'

const server = createTestHarness({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  workers: [{ configPath: './wrangler.sandbox.jsonc' }],
})
const worker = server.getWorker<{ DB: D1Database }>()
let database: D1Database

const at = '2026-12-01T00:00:00.000Z'
const BASELINE = '0055_d1_name_cutover_clean_rebuild_v2.sql'
const BACKFILL = '0142_bot_destination_audience.sql'

async function runSql(source: string, keepPragma = true) {
  await database.batch(
    unstable_splitSqlQuery(source)
      .filter((statement) => keepPragma || !/^\s*PRAGMA/iu.test(statement))
      .map((statement) => database.prepare(statement)),
  )
}

async function migrate(include: (name: string) => boolean) {
  await runSql(
    readFileSync(
      new URL(`../../db/baselines/${BASELINE}`, import.meta.url),
      'utf8',
    ),
    false,
  )
  for (const name of readdirSync(
    new URL('../../db/migrations/', import.meta.url),
  ).sort()) {
    if (name <= BASELINE || !name.endsWith('.sql') || !include(name)) continue
    await runSql(
      readFileSync(
        new URL(`../../db/migrations/${name}`, import.meta.url),
        'utf8',
      ),
    )
  }
}

beforeAll(async () => {
  await server.listen()
  database = (await worker.getEnv()).DB
  await migrate(() => true)
})

afterAll(async () => {
  await server.close()
})

async function seedWorkspace(prefix: string) {
  const owner = `${prefix}-owner`
  const ws = `${prefix}-ws`
  await database.batch([
    database
      .prepare(
        "INSERT INTO workspaces (id, name, plan, created_at) VALUES (?, ?, 'team', ?)",
      )
      .bind(ws, prefix, at),
    database
      .prepare(
        "INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id, kind) VALUES (?, ?, 1, ?, ?, ?, ?, 'human')",
      )
      .bind(owner, `${prefix}@example.com`, prefix, at, at, ws),
    database
      .prepare(
        "INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at) VALUES (?, ?, 'owner', 'active', ?, ?)",
      )
      .bind(ws, owner, at, at),
  ])
  return { id: owner, workspaceId: ws, email: `${prefix}@example.com` }
}

async function seedProject(
  prefix: string,
  name: string,
  base: 'workspace' | 'private',
) {
  await database
    .prepare(
      "INSERT INTO artifact_containers (id, workspace_id, kind, name, base_visibility, created_by_id, created_at, updated_at) VALUES (?, ?, 'project', ?, ?, ?, ?, ?)",
    )
    .bind(
      `${prefix}-${name}`,
      `${prefix}-ws`,
      name,
      base,
      `${prefix}-owner`,
      at,
      at,
    )
    .run()
  return `${prefix}-${name}`
}

function sessionUser(user: {
  id: string
  workspaceId: string
  email: string
  kind: 'human' | 'bot'
}) {
  return {
    ...user,
    emailVerified: true,
    hd: 'example.com',
    name: user.id,
    image: null,
    msTenantId: null,
    locale: 'en' as const,
  }
}

async function audience(projectId: string, email: string) {
  return (
    await database
      .prepare(
        'SELECT role FROM project_share_defaults WHERE project_container_id = ? AND lower(email) = lower(?)',
      )
      .bind(projectId, email)
      .all<{ role: string }>()
  ).results.map((row) => row.role)
}

test('a new bot gets a Can post audience row on each destination, a workspace project included', async () => {
  const { createWorkspaceBot } =
    await import('../services/bot/bot-members.server')
  const prefix = 'grant'
  const actor = await seedWorkspace(prefix)
  const open = await seedProject(prefix, 'open', 'workspace')
  const second = await seedProject(prefix, 'second', 'workspace')
  const closed = await seedProject(prefix, 'closed', 'private')
  const db = createDb(database)
  const bot = await createWorkspaceBot(db, actor, {
    name: 'Reports',
    projectId: open,
    projectIds: [open, second, closed],
  })
  if (bot.kind !== 'ok') throw new Error(bot.kind)
  for (const project of [open, second, closed])
    expect(await audience(project, bot.email), project).toEqual(['contributor'])
  await db.destroy()
})

test('changing destinations gives a newly added workspace project a Can post audience row', async () => {
  const { createWorkspaceBot, listWorkspaceBots } =
    await import('../services/bot/bot-members.server')
  const { updateWorkspaceBotDestinations } =
    await import('../services/bot/bot-destinations.server')
  const prefix = 'update'
  const actor = await seedWorkspace(prefix)
  const open = await seedProject(prefix, 'open', 'workspace')
  const added = await seedProject(prefix, 'added', 'workspace')
  const db = createDb(database)
  const bot = await createWorkspaceBot(db, actor, {
    name: 'Reports',
    projectId: open,
    projectIds: [open],
  })
  if (bot.kind !== 'ok') throw new Error(bot.kind)
  const inventory = (await listWorkspaceBots(db, actor.workspaceId))[0]!
  expect(
    await updateWorkspaceBotDestinations(db, actor, {
      botUserId: bot.botUserId,
      projectId: open,
      projectIds: [open, added],
      revision: inventory.destinationRevision!,
    }),
  ).toEqual({ kind: 'ok' })
  expect(await audience(added, bot.email)).toEqual(['contributor'])
  await db.destroy()
})

test('the backfill gives every ordinary bot a Can post audience row on each destination it lacks one on, and running it again changes nothing', async () => {
  await server.reset()
  database = (await worker.getEnv()).DB
  await migrate((name) => name < BACKFILL)
  const prefix = 'backfill'
  await seedWorkspace(prefix)
  const open = await seedProject(prefix, 'open', 'workspace')
  const closed = await seedProject(prefix, 'closed', 'private')
  const viewed = await seedProject(prefix, 'viewed', 'workspace')
  const kinds = ['ordinary', 'revoked', 'bridge', 'human'] as const
  for (const kind of kinds) {
    await database.batch([
      database
        .prepare(
          "INSERT INTO users (id, email, email_verified, name, kind, workspace_id, created_at, updated_at) VALUES (?, ?, 1, ?, ?, 'backfill-ws', ?, ?)",
        )
        .bind(
          kind,
          kind === 'ordinary'
            ? 'Ordinary@Bots.ArtifactShare.invalid'
            : `${kind}@bots.artifactshare.invalid`,
          kind,
          kind === 'human' ? 'human' : 'bot',
          at,
          at,
        ),
      database
        .prepare(
          "INSERT INTO agent_profiles (id, user_id, workspace_id, created_at) VALUES (?, ?, 'backfill-ws', ?)",
        )
        .bind(`${kind}-profile`, kind, at),
    ])
    if (kind === 'bridge')
      await database
        .prepare(
          "INSERT INTO bridge_authorities (id, workspace_id, bot_user_id, agent_profile_id, source_kind, source_installation_id, external_workspace_id, fallback_project_id, created_at, updated_at) VALUES ('bridge', 'backfill-ws', 'bridge', 'bridge-profile', 'qm', 'test', 'test', ?, ?, ?)",
        )
        .bind(open, at, at)
        .run()
    await database
      .prepare(
        "INSERT INTO cli_family_authorities (family_id, user_id, preset, workspace_id, project_id, project_name_snapshot, agent_profile_id, bridge_authority_id, status, created_at, updated_at) VALUES (?, ?, 'agent', 'backfill-ws', ?, 'open', ?, ?, ?, ?, ?)",
      )
      .bind(
        kind,
        kind,
        open,
        `${kind}-profile`,
        kind === 'bridge' ? 'bridge' : null,
        kind === 'revoked' ? 'revoked' : 'active',
        at,
        at,
      )
      .run()
  }
  const destinationAt = '2026-11-01T00:00:00.000Z'
  for (const family of ['ordinary', 'revoked'])
    for (const project of [open, closed, viewed])
      await database
        .prepare(
          'INSERT INTO bot_destination_projects (family_id, project_id, project_name_snapshot, created_at) VALUES (?, ?, ?, ?)',
        )
        .bind(family, project, project, destinationAt)
        .run()
  await database.batch([
    database
      .prepare(
        "INSERT INTO project_share_defaults (id, project_container_id, email, role, created_at, updated_at) VALUES ('closed-row', ?, 'ordinary@bots.artifactshare.invalid', 'contributor', ?, ?)",
      )
      .bind(closed, at, at),
    database
      .prepare(
        "INSERT INTO project_share_defaults (id, project_container_id, email, role, created_at, updated_at) VALUES ('viewed-row', ?, 'ordinary@bots.artifactshare.invalid', 'viewer', ?, ?)",
      )
      .bind(viewed, at, at),
  ])
  const source = readFileSync(
    new URL(`../../db/migrations/${BACKFILL}`, import.meta.url),
    'utf8',
  )
  const snapshot = async () =>
    (
      await database
        .prepare(
          'SELECT id, project_container_id, email, role, display_name, created_by_id, created_at, updated_at FROM project_share_defaults ORDER BY project_container_id, email',
        )
        .all<Record<string, unknown>>()
    ).results
  await runSql(source)
  const after = await snapshot()
  expect(after.map(({ id: _id, ...row }) => row)).toEqual([
    {
      project_container_id: closed,
      email: 'ordinary@bots.artifactshare.invalid',
      role: 'contributor',
      display_name: null,
      created_by_id: null,
      created_at: at,
      updated_at: at,
    },
    {
      project_container_id: open,
      email: 'Ordinary@Bots.ArtifactShare.invalid',
      role: 'contributor',
      display_name: 'ordinary',
      created_by_id: null,
      created_at: destinationAt,
      updated_at: destinationAt,
    },
    {
      project_container_id: viewed,
      email: 'ordinary@bots.artifactshare.invalid',
      role: 'viewer',
      display_name: null,
      created_by_id: null,
      created_at: at,
      updated_at: at,
    },
  ])
  await runSql(source)
  expect(await snapshot()).toEqual(after)
})
