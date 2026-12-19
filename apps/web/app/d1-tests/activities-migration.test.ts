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
const ACTIVITIES = '0146_activities.sql'
const DROP_EVENTS = '0147_drop_events.sql'
const AUDIT_ACTIVITIES = '0148_audit_activities.sql'
const DROP_AUDIT_EVENTS = '0149_drop_audit_events.sql'
const SECURITY_ACTIVITIES = '0150_security_activities.sql'
const DROP_SECURITY = '0151_drop_security_audit_records.sql'

interface SeededAuditEvent {
  id: string
  actor: string | null
  action: string
  subjectType: string
  subjectId: string
  detail: string
}

const REMOVAL: SeededAuditEvent = {
  id: 'removal',
  actor: 'owner',
  action: 'member.remove',
  subjectType: 'user',
  subjectId: 'owner',
  detail: '{"email":"owner@example.com"}',
}
const ATTEMPTING: SeededAuditEvent = {
  id: 'access-request-notification:x',
  actor: null,
  action: 'access_request.email.attempting',
  subjectType: 'access_request',
  subjectId: 'request-1',
  detail: '{"delivery_outcome":"attempting"}',
}
const SUCCEEDED: SeededAuditEvent = {
  id: 'access-request-notification:y',
  actor: null,
  action: 'access_request.email.succeeded',
  subjectType: 'access_request',
  subjectId: 'request-2',
  detail: '{"delivery_outcome":"succeeded"}',
}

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

async function rows(table: string) {
  return (
    await database
      .prepare(
        `SELECT id, workspace_id, type, shareable_id, actor_user_id, subject_id, payload, created_at FROM ${table} ORDER BY id`,
      )
      .all()
  ).results
}

async function feedRows() {
  return (
    await database
      .prepare(
        `SELECT id, workspace_id, type, shareable_id, actor_user_id, subject_id, payload, created_at FROM activities WHERE subject_type IS NULL ORDER BY id`,
      )
      .all()
  ).results
}

async function auditRows() {
  return (
    await database
      .prepare(
        `SELECT id, workspace_id, type, shareable_id, actor_user_id, subject_type, subject_id, payload, created_at FROM activities WHERE subject_type IS NOT NULL ORDER BY id`,
      )
      .all()
  ).results
}

async function auditEventRows() {
  return (
    await database
      .prepare(
        `SELECT id, workspace_id, actor_user_id, action, subject_type, subject_id, detail, created_at FROM audit_events ORDER BY id`,
      )
      .all()
  ).results
}

async function attemptIds() {
  return (
    await database
      .prepare(
        'SELECT id FROM access_request_notification_attempts ORDER BY id',
      )
      .all<{ id: string }>()
  ).results.map((row) => row.id)
}

async function insertAuditEvent(event: SeededAuditEvent) {
  await database
    .prepare(
      `INSERT INTO audit_events (id, workspace_id, actor_user_id, action, subject_type, subject_id, detail, created_at)
       VALUES (?1, 'ws', ?2, ?3, ?4, ?5, ?6, ?7)`,
    )
    .bind(
      event.id,
      event.actor,
      event.action,
      event.subjectType,
      event.subjectId,
      event.detail,
      at,
    )
    .run()
}

async function seedAuditEvents() {
  for (const event of [REMOVAL, ATTEMPTING, SUCCEEDED])
    await insertAuditEvent(event)
}

function activityOf(event: SeededAuditEvent) {
  return {
    id: event.id,
    workspace_id: 'ws',
    type: event.action,
    shareable_id: null,
    actor_user_id: event.actor,
    subject_type: event.subjectType,
    subject_id: event.subjectId,
    payload: event.detail,
    created_at: at,
  }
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
    if (name <= BASELINE || name >= ACTIVITIES || !name.endsWith('.sql'))
      continue
    await runSql(migrationSql(name))
  }
  await database.batch(
    [
      "INSERT INTO workspaces (id, name, plan, created_at) VALUES ('ws', 'ws', 'team', ?1)",
      "INSERT INTO users (id, email, email_verified, name, kind, workspace_id, created_at, updated_at) VALUES ('owner', 'owner@example.com', 1, 'owner', 'human', 'ws', ?1, ?1)",
      "INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at) VALUES ('inbox', 'ws', 'inbox', 'owner', 'owner', 'Inbox', ?1, ?1)",
      "INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, created_at, updated_at, container_id) VALUES ('artifact', 'ws', 'owner', 'Report', 'html_page', 'workspace', ?1, ?1, 'inbox')",
      "INSERT INTO events (id, workspace_id, type, shareable_id, actor_user_id, subject_id, payload, created_at) VALUES ('view', 'ws', 'artifact_viewed', 'artifact', NULL, NULL, NULL, ?1)",
      "INSERT INTO events (id, workspace_id, type, shareable_id, actor_user_id, subject_id, payload, created_at) VALUES ('visibility', 'ws', 'visibility_changed', 'artifact', 'owner', 'change', '{\"from\":\"private\",\"to\":\"workspace\"}', ?1)",
    ].map((statement) => database.prepare(statement).bind(at)),
  )
})

test('copies every event, then copies what the previous Worker still writes', async () => {
  await runSql(migrationSql(ACTIVITIES))
  expect(await rows('activities')).toEqual(await rows('events'))
  expect(await rows('activities')).toHaveLength(2)

  await database
    .prepare(
      "INSERT INTO events (id, workspace_id, type, shareable_id, actor_user_id, subject_id, payload, created_at) VALUES ('late-view', 'ws', 'artifact_viewed', 'artifact', NULL, NULL, NULL, ?)",
    )
    .bind(at)
    .run()

  expect(await rows('activities')).toEqual(await rows('events'))
  expect(
    await database
      .prepare("SELECT name FROM sqlite_master WHERE name LIKE '_migration_%'")
      .all(),
  ).toMatchObject({ results: [] })
})

test('keeps activities after the artifact and its events are deleted', async () => {
  await runSql(migrationSql(ACTIVITIES))

  await database.prepare("DELETE FROM shareables WHERE id = 'artifact'").run()

  expect(await rows('events')).toEqual([])
  expect(await rows('activities')).toHaveLength(2)
})

test('drops events and its trigger once every row is in activities', async () => {
  await runSql(migrationSql(ACTIVITIES))
  await runSql(migrationSql(DROP_EVENTS))

  expect(
    await database
      .prepare(
        "SELECT name FROM sqlite_master WHERE name IN ('events', 'events_copy_to_activities') OR name LIKE '_migration_%'",
      )
      .all(),
  ).toMatchObject({ results: [] })
  expect(await rows('activities')).toHaveLength(2)
})

test('keeps events when a row is missing from activities', async () => {
  await runSql(migrationSql(ACTIVITIES))
  await database.prepare("DELETE FROM activities WHERE id = 'view'").run()

  await expect(runSql(migrationSql(DROP_EVENTS))).rejects.toThrow()

  expect(await rows('events')).toHaveLength(2)
})

test('moves the audit log into activities and leaves the feed rows alone', async () => {
  await seedAuditEvents()
  await runSql(migrationSql(ACTIVITIES))
  await runSql(migrationSql(DROP_EVENTS))
  const feed = await rows('activities')
  expect(feed).toHaveLength(2)

  await runSql(migrationSql(AUDIT_ACTIVITIES))

  expect(await feedRows()).toEqual(feed)
  expect(await auditRows()).toEqual([
    activityOf(SUCCEEDED),
    activityOf(REMOVAL),
  ])
  expect(await attemptIds()).toEqual([ATTEMPTING.id, SUCCEEDED.id])
})

test('copies what the previous Worker still writes to audit_events', async () => {
  await seedAuditEvents()
  await runSql(migrationSql(ACTIVITIES))
  await runSql(migrationSql(DROP_EVENTS))
  await runSql(migrationSql(AUDIT_ACTIVITIES))

  const late: SeededAuditEvent = {
    id: 'late-bot',
    actor: 'owner',
    action: 'bot.create',
    subjectType: 'user',
    subjectId: 'owner',
    detail: '{"name":"Nightly"}',
  }
  const lateAttempt: SeededAuditEvent = {
    id: 'access-request-notification:z',
    actor: null,
    action: 'access_request.slack.attempting',
    subjectType: 'access_request',
    subjectId: 'request-3',
    detail: '{"delivery_outcome":"attempting"}',
  }
  await insertAuditEvent(late)
  await insertAuditEvent(lateAttempt)

  expect(await auditRows()).toEqual([
    activityOf(SUCCEEDED),
    activityOf(late),
    activityOf(REMOVAL),
  ])
  expect(await attemptIds()).toEqual([
    ATTEMPTING.id,
    SUCCEEDED.id,
    lateAttempt.id,
  ])

  await database
    .prepare(
      `UPDATE audit_events SET action = 'access_request.slack.succeeded', detail = ?1 WHERE id = ?2`,
    )
    .bind('{"delivery_outcome":"succeeded"}', lateAttempt.id)
    .run()

  expect(await auditRows()).toEqual([
    activityOf(SUCCEEDED),
    activityOf({
      ...lateAttempt,
      action: 'access_request.slack.succeeded',
      detail: '{"delivery_outcome":"succeeded"}',
    }),
    activityOf(late),
    activityOf(REMOVAL),
  ])
})

test('aborts and keeps both tables when an audit id already names an activity', async () => {
  await seedAuditEvents()
  await runSql(migrationSql(ACTIVITIES))
  await runSql(migrationSql(DROP_EVENTS))
  await database
    .prepare(
      `INSERT INTO activities (id, workspace_id, type, shareable_id, actor_user_id, subject_id, payload, created_at)
       VALUES (?1, 'ws', 'artifact_viewed', 'artifact', NULL, NULL, NULL, ?2)`,
    )
    .bind(REMOVAL.id, at)
    .run()
  const feed = await rows('activities')
  const audited = await auditEventRows()

  await expect(runSql(migrationSql(AUDIT_ACTIVITIES))).rejects.toThrow()

  expect(await rows('activities')).toEqual(feed)
  expect(await auditEventRows()).toEqual(audited)
  expect(
    await database
      .prepare(
        `SELECT name FROM sqlite_master WHERE name IN ('activities_next', 'access_request_notification_attempts') OR name LIKE '_migration_%'`,
      )
      .all(),
  ).toMatchObject({ results: [] })
})

async function applyThroughAuditActivities() {
  await seedAuditEvents()
  for (const name of [ACTIVITIES, DROP_EVENTS, AUDIT_ACTIVITIES])
    await runSql(migrationSql(name))
}

test('drops audit_events and records access requests in activities', async () => {
  await applyThroughAuditActivities()
  const audit = await auditRows()

  await runSql(migrationSql(DROP_AUDIT_EVENTS))

  expect(
    await database
      .prepare(
        "SELECT name FROM sqlite_master WHERE name = 'audit_events' OR name LIKE 'audit_events_%' OR name LIKE '_migration_%'",
      )
      .all(),
  ).toMatchObject({ results: [] })
  expect(await auditRows()).toEqual(audit)

  await database
    .prepare(
      "INSERT INTO access_requests (id, shareable_id, requester_user_id, handler_user_id, status, created_at, updated_at) VALUES ('request', 'artifact', 'owner', 'owner', 'pending', ?1, ?1)",
    )
    .bind(at)
    .run()

  expect(
    await database
      .prepare(
        "SELECT type, subject_type, subject_id, shareable_id FROM activities WHERE id = 'access-request-created:request'",
      )
      .all(),
  ).toMatchObject({
    results: [
      {
        type: 'access_request.created',
        subject_type: 'access_request',
        subject_id: 'request',
        shareable_id: null,
      },
    ],
  })
})

test('keeps audit_events when an audit row is missing from activities', async () => {
  await applyThroughAuditActivities()
  await database.prepare("DELETE FROM activities WHERE id = 'removal'").run()

  await expect(runSql(migrationSql(DROP_AUDIT_EVENTS))).rejects.toThrow()

  expect(await auditEventRows()).toHaveLength(3)
})

async function insertSecurityRecord(id: string, clientId: string | null) {
  await database
    .prepare(
      `INSERT INTO security_audit_records (id, workspace_id, actor_type, actor_id, client_type, client_id, subject_type, subject_id, action, created_at)
       VALUES (?1, 'ws', 'user', 'owner', ?2, ?3, 'shareable', 'artifact', 'artifact.update', ?4)`,
    )
    .bind(id, clientId ? 'oauth_client' : 'development', clientId, at)
    .run()
}

async function securityRows() {
  return (
    await database
      .prepare(
        'SELECT id, workspace_id, type, shareable_id, actor_user_id, subject_type, subject_id, client_type, client_id, payload, created_at FROM activities WHERE client_type IS NOT NULL ORDER BY id',
      )
      .all()
  ).results
}

function securityActivity(id: string, clientId: string | null) {
  return {
    id,
    workspace_id: 'ws',
    type: 'artifact.update',
    shareable_id: null,
    actor_user_id: 'owner',
    subject_type: 'shareable',
    subject_id: 'artifact',
    client_type: clientId ? 'oauth_client' : 'development',
    client_id: clientId,
    payload: null,
    created_at: at,
  }
}

test('moves security records into activities, then copies what the previous Worker still writes', async () => {
  await insertSecurityRecord('mcp', 'client-1')
  await insertSecurityRecord('dev', null)
  await applyThroughAuditActivities()
  await runSql(migrationSql(DROP_AUDIT_EVENTS))
  const audit = await auditRows()

  await runSql(migrationSql(SECURITY_ACTIVITIES))

  expect(await securityRows()).toEqual([
    securityActivity('dev', null),
    securityActivity('mcp', 'client-1'),
  ])
  await insertSecurityRecord('late', 'client-2')
  expect(await securityRows()).toContainEqual(
    securityActivity('late', 'client-2'),
  )
  expect(await auditRows()).toEqual(expect.arrayContaining(audit))
  expect(await auditRows()).toHaveLength(audit.length + 3)
  await expect(
    database
      .prepare(
        "INSERT INTO activities (id, workspace_id, type, actor_user_id, subject_type, subject_id, client_type, created_at) VALUES ('no-client', 'ws', 'artifact.update', 'owner', 'shareable', 'artifact', 'oauth_client', ?1)",
      )
      .bind(at)
      .run(),
  ).rejects.toThrow()
})

async function applyThroughSecurityActivities() {
  await insertSecurityRecord('mcp', 'client-1')
  await applyThroughAuditActivities()
  await runSql(migrationSql(DROP_AUDIT_EVENTS))
  await runSql(migrationSql(SECURITY_ACTIVITIES))
}

test('drops security_audit_records once every record is in activities', async () => {
  await applyThroughSecurityActivities()

  await runSql(migrationSql(DROP_SECURITY))

  expect(
    await database
      .prepare(
        "SELECT name FROM sqlite_master WHERE name LIKE 'security_audit_records%' OR name LIKE '_migration_%'",
      )
      .all(),
  ).toMatchObject({ results: [] })
  expect(await securityRows()).toEqual([securityActivity('mcp', 'client-1')])
})

test('keeps security_audit_records when a record is missing from activities', async () => {
  await applyThroughSecurityActivities()
  await database.prepare("DELETE FROM activities WHERE id = 'mcp'").run()

  await expect(runSql(migrationSql(DROP_SECURITY))).rejects.toThrow()

  expect(
    (
      await database
        .prepare('SELECT id FROM security_audit_records')
        .all<{ id: string }>()
    ).results,
  ).toEqual([{ id: 'mcp' }])
})
