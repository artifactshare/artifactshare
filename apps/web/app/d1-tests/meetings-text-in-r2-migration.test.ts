import { readFileSync, readdirSync } from 'node:fs'
import { unstable_splitSqlQuery } from 'wrangler'
import { createD1TestServer, d1TestWorker } from '../test/d1-test-server'
import { afterAll, beforeAll, beforeEach, expect, test } from 'vitest'

const server = createD1TestServer()
const worker = d1TestWorker(server)
let database: D1Database

const at = '2026-12-01T00:00:00.000Z'
const BASELINE = '0055_d1_name_cutover_clean_rebuild_v2.sql'
const TEXT_IN_R2 = '0180_meetings_text_only_in_r2.sql'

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
    if (name <= BASELINE || name >= TEXT_IN_R2 || !name.endsWith('.sql'))
      continue
    await runSql(migrationSql(name))
  }
  await database.batch(
    [
      "INSERT INTO workspaces (id, name, plan, created_at) VALUES ('ws', 'ws', 'team', ?1)",
      "INSERT INTO users (id, email, email_verified, name, kind, workspace_id, created_at, updated_at) VALUES ('owner', 'owner@example.com', 1, 'owner', 'human', 'ws', ?1, ?1)",
      "INSERT INTO artifact_containers (id, workspace_id, kind, name, base_visibility, created_by_id, created_at, updated_at) VALUES ('project', 'ws', 'project', 'project', 'workspace', 'owner', ?1, ?1)",
      "INSERT INTO shareables (id, workspace_id, owner_user_id, container_id, artifact_kind, name, visibility, created_at, updated_at) VALUES ('copied', 'ws', 'owner', 'project', 'markdown_page', 'copied', 'private', ?1, ?1), ('later', 'ws', 'owner', 'project', 'markdown_page', 'later', 'private', ?1, ?1)",
    ].map((statement) => database.prepare(statement).bind(at)),
  )
})

async function insertMeeting(shareableId: string, r2Key: string | null) {
  await database
    .prepare(
      "INSERT INTO meetings (shareable_id, recorder_user_id, started_at, seconds, transcript, notes, app_data, r2_key, updated_at) VALUES (?1, 'owner', ?2, 60, '[]', 'notes', NULL, ?3, ?2)",
    )
    .bind(shareableId, at, r2Key)
    .run()
}

async function meetings() {
  return (
    await database.prepare('SELECT * FROM meetings ORDER BY shareable_id').all()
  ).results
}

test('keeps a copied meeting and still takes the insert of the previous Worker', async () => {
  await insertMeeting('copied', 'meetings/copied/1.json')
  const before = await meetings()

  await runSql(migrationSql(TEXT_IN_R2))

  expect(await meetings()).toEqual(before)
  await expect(insertMeeting('later', null)).rejects.toThrow(/NOT NULL/)
  await insertMeeting('later', 'meetings/later/1.json')
  await database.prepare("DELETE FROM shareables WHERE id = 'copied'").run()
  expect(await meetings()).toMatchObject([{ shareable_id: 'later' }])
})

test('stops with the text in place while a meeting is not copied', async () => {
  await insertMeeting('copied', null)
  const before = await meetings()

  await expect(runSql(migrationSql(TEXT_IN_R2))).rejects.toThrow(/NOT NULL/)

  expect(await meetings()).toEqual(before)
})
