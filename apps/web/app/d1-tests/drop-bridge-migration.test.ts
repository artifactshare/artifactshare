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
const DROP_BRIDGE = '0145_drop_bridge.sql'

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
    if (name <= BASELINE || name >= DROP_BRIDGE || !name.endsWith('.sql'))
      continue
    await runSql(migrationSql(name))
  }
  await database.batch(
    [
      "INSERT INTO workspaces (id, name, plan, created_at) VALUES ('ws', 'ws', 'team', ?1)",
      "INSERT INTO users (id, email, email_verified, name, kind, workspace_id, created_at, updated_at) VALUES ('owner', 'owner@example.com', 1, 'owner', 'human', 'ws', ?1, ?1)",
      "INSERT INTO users (id, email, email_verified, name, kind, workspace_id, created_at, updated_at) VALUES ('bot', 'bot@bots.artifactshare.invalid', 1, 'bot', 'bot', 'ws', ?1, ?1)",
      "INSERT INTO artifact_containers (id, workspace_id, kind, name, base_visibility, created_by_id, created_at, updated_at) VALUES ('project', 'ws', 'project', 'project', 'workspace', 'owner', ?1, ?1)",
      "INSERT INTO agent_profiles (id, user_id, workspace_id, created_at) VALUES ('profile', 'bot', 'ws', ?1)",
      "INSERT INTO cli_family_authorities (family_id, user_id, preset, workspace_id, project_id, project_name_snapshot, agent_profile_id, status, created_at, updated_at) VALUES ('family', 'bot', 'agent', 'ws', 'project', 'project', 'profile', 'active', ?1, ?1)",
      "INSERT INTO sessions (id, user_id, token, expires_at, created_at, updated_at) VALUES ('session', 'bot', 'token', '2099-01-01', ?1, ?1)",
      "INSERT INTO cli_session_authorities (session_id, family_id, kind, preset, workspace_id, project_id, agent_profile_id, bearer_only, created_at) VALUES ('session', 'family', 'family', 'agent', 'ws', 'project', 'profile', 1, ?1)",
      "INSERT INTO bot_destination_projects (family_id, project_id, project_name_snapshot, created_at) VALUES ('family', 'project', 'project', ?1)",
    ].map((statement) => database.prepare(statement).bind(at)),
  )
})

const children = [
  'cli_family_authorities',
  'cli_session_authorities',
  'bot_destination_projects',
]

async function rows(table: string) {
  return (await database.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all())
    .results
}

test('keeps every credential row and drops the bridge tables', async () => {
  const before = await Promise.all(children.map(rows))

  await runSql(migrationSql(DROP_BRIDGE))

  const after = await Promise.all(children.map(rows))
  expect(after).toEqual(
    before.map((table) =>
      table.map(({ bridge_authority_id: _drop, ...row }) => row),
    ),
  )
  const left = await database
    .prepare(
      "SELECT name FROM sqlite_master WHERE name LIKE 'bridge%' OR name LIKE '%_tmp' OR name LIKE '_migration_%'",
    )
    .all()
  expect(left.results).toEqual([])
  await expect(
    database
      .prepare(
        "INSERT INTO bot_destination_projects (family_id, project_id, project_name_snapshot, created_at) VALUES ('missing', 'project', 'project', ?)",
      )
      .bind(at)
      .run(),
  ).rejects.toThrow()
})

test('aborts without dropping anything while a bridge row exists', async () => {
  await database
    .prepare(
      "INSERT INTO bridge_authorities (id, workspace_id, bot_user_id, agent_profile_id, source_kind, source_installation_id, external_workspace_id, created_at, updated_at) VALUES ('bridge', 'ws', 'bot', 'profile', 'qm', 'install', 'external', ?, ?)",
    )
    .bind(at, at)
    .run()

  await expect(runSql(migrationSql(DROP_BRIDGE))).rejects.toThrow()

  expect(
    await database.prepare('SELECT id FROM bridge_authorities').all(),
  ).toMatchObject({ results: [{ id: 'bridge' }] })
  expect(await rows('bot_destination_projects')).toHaveLength(1)
})
