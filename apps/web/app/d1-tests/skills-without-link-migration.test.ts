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
const expires = '2027-01-01T00:00:00.000Z'
const BASELINE = '0055_d1_name_cutover_clean_rebuild_v2.sql'
const SKILLS_WITHOUT_LINK = '0168_skills_without_link.sql'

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

function insertShareable(id: string, kind: string, visibility: string) {
  return database
    .prepare(
      "INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, link_expires_at, created_at, updated_at, container_id) VALUES (?1, 'ws', 'owner', ?1, ?2, ?3, ?4, ?5, ?5, 'inbox')",
    )
    .bind(id, kind, visibility, visibility === 'link' ? expires : null, at)
}

async function shareables() {
  return (
    await database
      .prepare(
        'SELECT id, visibility, link_expires_at, updated_at FROM shareables ORDER BY id',
      )
      .all()
  ).results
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
    if (
      name <= BASELINE ||
      name >= SKILLS_WITHOUT_LINK ||
      !name.endsWith('.sql')
    )
      continue
    await runSql(migrationSql(name))
  }
  await database.batch([
    ...[
      "INSERT INTO workspaces (id, name, plan, created_at) VALUES ('ws', 'ws', 'team', ?1)",
      "INSERT INTO users (id, email, email_verified, name, kind, workspace_id, created_at, updated_at) VALUES ('owner', 'owner@example.com', 1, 'owner', 'human', 'ws', ?1, ?1)",
      "INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at) VALUES ('inbox', 'ws', 'inbox', 'owner', 'owner', 'Inbox', ?1, ?1)",
    ].map((statement) => database.prepare(statement).bind(at)),
    insertShareable('file-link', 'html_page', 'link'),
    insertShareable('skill-link', 'skill', 'link'),
    insertShareable('skill-private', 'skill', 'private'),
  ])
})

test('a skill shared by link becomes visible to its workspace, and files keep their links', async () => {
  await runSql(migrationSql(SKILLS_WITHOUT_LINK))

  expect(await shareables()).toEqual([
    {
      id: 'file-link',
      visibility: 'link',
      link_expires_at: expires,
      updated_at: at,
    },
    {
      id: 'skill-link',
      visibility: 'workspace',
      link_expires_at: null,
      updated_at: at,
    },
    {
      id: 'skill-private',
      visibility: 'private',
      link_expires_at: null,
      updated_at: at,
    },
  ])
})

test('after the migration no write can share a skill by link', async () => {
  await runSql(migrationSql(SKILLS_WITHOUT_LINK))

  await expect(
    insertShareable('new-skill', 'skill', 'link').run(),
  ).rejects.toThrow('a skill cannot be shared by link')
  await expect(
    database
      .prepare(
        "UPDATE shareables SET visibility = 'link' WHERE id = 'skill-private'",
      )
      .run(),
  ).rejects.toThrow('a skill cannot be shared by link')
  await expect(
    database
      .prepare(
        "UPDATE shareables SET artifact_kind = 'skill' WHERE id = 'file-link'",
      )
      .run(),
  ).rejects.toThrow('a skill cannot be shared by link')
  await database
    .prepare("UPDATE shareables SET visibility = 'link' WHERE id = 'file-link'")
    .run()
  await insertShareable('new-file', 'html_page', 'link').run()
  expect(
    (await shareables()).map(({ id, visibility }) => ({ id, visibility })),
  ).toEqual([
    { id: 'file-link', visibility: 'link' },
    { id: 'new-file', visibility: 'link' },
    { id: 'skill-link', visibility: 'workspace' },
    { id: 'skill-private', visibility: 'private' },
  ])
})
