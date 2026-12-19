import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createTestHarness, unstable_splitSqlQuery } from 'wrangler'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'

const server = createTestHarness({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  workers: [{ configPath: '../sandbox/wrangler.jsonc' }],
})
const worker = server.getWorker<{ DB: D1Database }>()
let database: D1Database

const at = '2026-12-01T00:00:00.000Z'
const BASELINE = '0055_d1_name_cutover_clean_rebuild_v2.sql'
const DROP_BOT_TABLES = '0153_drop_bot_tables.sql'
const botEmail = (name: string) => `${name}@bots.artifactshare.invalid`

async function runSql(source: string, keepPragma = true) {
  await database.batch(
    unstable_splitSqlQuery(source)
      .filter((statement) => keepPragma || !/^\s*PRAGMA/iu.test(statement))
      .map((statement) => database.prepare(statement)),
  )
}

function migrationSql(name: string) {
  return readFileSync(
    new URL(`../../db/migrations/${name}`, import.meta.url),
    'utf8',
  )
}

beforeAll(async () => {
  await server.listen()
})

afterAll(async () => {
  await server.close()
})

beforeEach(async () => {
  await server.reset()
  database = (await worker.getEnv()).DB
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
    if (name <= BASELINE || name >= DROP_BOT_TABLES || !name.endsWith('.sql'))
      continue
    await runSql(migrationSql(name))
  }
  await database.batch(
    [
      "INSERT INTO workspaces (id, name, plan, created_at) VALUES ('ws', 'ws', 'team', ?1)",
      "INSERT INTO users (id, email, email_verified, name, kind, workspace_id, created_at, updated_at) VALUES ('owner', 'owner@example.com', 1, 'owner', 'human', 'ws', ?1, ?1)",
      "INSERT INTO users (id, email, email_verified, name, kind, workspace_id, created_at, updated_at) VALUES ('manager', 'manager@example.com', 1, 'manager', 'human', 'ws', ?1, ?1)",
      "INSERT INTO artifact_containers (id, workspace_id, kind, name, base_visibility, created_by_id, created_at, updated_at) VALUES ('open', 'ws', 'project', 'Open', 'workspace', 'owner', ?1, ?1)",
      "INSERT INTO artifact_containers (id, workspace_id, kind, name, base_visibility, created_by_id, created_at, updated_at) VALUES ('closed', 'ws', 'project', 'Closed', 'private', 'manager', ?1, ?1)",
    ].map((statement) => database.prepare(statement).bind(at)),
  )
  for (const bot of ['posting', 'viewing'])
    await database.batch(
      [
        "INSERT INTO users (id, email, email_verified, name, kind, workspace_id, created_at, updated_at) VALUES (?1, ?2, 1, ?1, 'bot', 'ws', ?3, ?3)",
        "INSERT INTO agent_profiles (id, user_id, workspace_id, created_at) VALUES (?1 || '-profile', ?1, 'ws', ?3)",
        "INSERT INTO cli_family_authorities (family_id, user_id, preset, workspace_id, project_id, project_name_snapshot, agent_profile_id, status, created_at, updated_at) VALUES (?1, ?1, 'agent', 'ws', 'open', 'Open', ?1 || '-profile', 'active', ?3, ?3)",
      ].map((statement) =>
        database.prepare(statement).bind(bot, botEmail(bot), at),
      ),
    )
  await database.batch(
    [
      // The dead rows: destinations 0142 turned into Can post roles, and the
      // project_bots rows 0152 turned into owners.
      "INSERT INTO bot_destination_projects (family_id, project_id, project_name_snapshot, created_at) VALUES ('posting', 'open', 'Open', ?1)",
      "INSERT INTO bot_destination_projects (family_id, project_id, project_name_snapshot, created_at) VALUES ('posting', 'closed', 'Closed', ?1)",
      "INSERT INTO bot_destination_projects (family_id, project_id, project_name_snapshot, created_at) VALUES ('viewing', 'open', 'Open', ?1)",
      "INSERT INTO project_bots (bot_user_id, project_id, issued_by_id, created_at) VALUES ('posting', 'open', 'manager', ?1)",
      "INSERT INTO project_bots (bot_user_id, project_id, issued_by_id, created_at) VALUES ('viewing', 'closed', 'manager', ?1)",
      // What decides a bot now: its roles, and the person who answers for it.
      // The viewing bot is ownerless, so a NULL owner has to survive too.
      "INSERT INTO project_share_defaults (id, project_container_id, email, role, display_name, created_by_id, created_at, updated_at) VALUES ('posting-open', 'open', 'posting@bots.artifactshare.invalid', 'contributor', 'posting', 'manager', ?1, ?1)",
      "INSERT INTO project_share_defaults (id, project_container_id, email, role, display_name, created_by_id, created_at, updated_at) VALUES ('posting-closed', 'closed', 'posting@bots.artifactshare.invalid', 'contributor', 'posting', 'manager', ?1, ?1)",
      "INSERT INTO project_share_defaults (id, project_container_id, email, role, display_name, created_by_id, created_at, updated_at) VALUES ('viewing-open', 'open', 'viewing@bots.artifactshare.invalid', 'viewer', 'viewing', 'manager', ?1, ?1)",
      "INSERT INTO bot_owners (bot_user_id, owner_user_id, owner_left_notice_at) VALUES ('posting', 'manager', NULL)",
      "INSERT INTO bot_owners (bot_user_id, owner_user_id, owner_left_notice_at) VALUES ('viewing', NULL, ?1)",
    ].map((statement) =>
      statement.includes('?1')
        ? database.prepare(statement).bind(at)
        : database.prepare(statement),
    ),
  )
})

// Everything the bot model reads after the drop. If the migration disturbed
// any of it, a bot would lose its identity, its permissions or its owner.
const kept = [
  'users',
  'bot_owners',
  'bot_inventory',
  'project_share_defaults',
  'cli_family_authorities',
  'artifact_containers',
]

async function rows(table: string) {
  return (await database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all())
    .results
}

async function leftovers() {
  return (
    await database
      .prepare(
        "SELECT name FROM sqlite_master WHERE name LIKE 'bot_destination_projects%'" +
          " OR name LIKE 'project_bots%' OR name LIKE '_migration_%'",
      )
      .all()
  ).results
}

// A bot with no bot_owners row: a Worker from before 0152 could still write
// project_bots, and dropping the table would take the only record of who
// answers for that bot with it.
async function seedOwnerlessBot() {
  await database.batch([
    database
      .prepare(
        "INSERT INTO users (id, email, email_verified, name, kind, workspace_id, created_at, updated_at) VALUES ('stray', ?2, 1, 'stray', 'bot', 'ws', ?1, ?1)",
      )
      .bind(at, botEmail('stray')),
    database
      .prepare(
        "INSERT INTO agent_profiles (id, user_id, workspace_id, created_at) VALUES ('stray-profile', 'stray', 'ws', ?1)",
      )
      .bind(at),
    database
      .prepare(
        "INSERT INTO cli_family_authorities (family_id, user_id, preset, workspace_id, project_id, project_name_snapshot, agent_profile_id, status, created_at, updated_at) VALUES ('stray', 'stray', 'agent', 'ws', 'open', 'Open', 'stray-profile', 'active', ?1, ?1)",
      )
      .bind(at),
  ])
}

test('drops both tables with their indexes and trigger, and leaves every bot, role and owner as it was', async () => {
  const before = await Promise.all(kept.map(rows))

  await runSql(migrationSql(DROP_BOT_TABLES))

  expect(await Promise.all(kept.map(rows))).toEqual(before)
  expect(await leftovers()).toEqual([])
  for (const table of ['bot_destination_projects', 'project_bots'])
    await expect(
      database.prepare(`SELECT 1 FROM ${table}`).all(),
    ).rejects.toThrow()
})

test.each([
  [
    'project_bots',
    "INSERT INTO project_bots (bot_user_id, project_id, issued_by_id, created_at) VALUES ('stray', 'open', 'manager', ?1)",
  ],
  [
    'bot_destination_projects',
    "INSERT INTO bot_destination_projects (family_id, project_id, project_name_snapshot, created_at) VALUES ('stray', 'open', 'Open', ?1)",
  ],
])(
  'aborts without dropping anything while %s names a bot with no owner',
  async (_table, seed) => {
    await seedOwnerlessBot()
    await database.prepare(seed).bind(at).run()
    const before = await Promise.all(
      ['bot_destination_projects', 'project_bots'].map(rows),
    )

    await expect(runSql(migrationSql(DROP_BOT_TABLES))).rejects.toThrow()

    expect(
      await Promise.all(['bot_destination_projects', 'project_bots'].map(rows)),
    ).toEqual(before)
    expect((await leftovers()).map((row) => row.name)).not.toContain(
      '_migration_0153_guard',
    )
  },
)
