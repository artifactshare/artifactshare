import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { createTestHarness, unstable_splitSqlQuery } from 'wrangler'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ env: {} }))

import { createDb } from '../services/db.server'
import { listProjectShareDefaults } from '../services/project/project-share-defaults.server'

const server = createTestHarness({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  workers: [{ configPath: './wrangler.sandbox.jsonc' }],
})
const worker = server.getWorker<{ DB: D1Database }>()
let database: D1Database

const at = '2026-09-17T00:00:00.000Z'
const edited = '2026-10-01T00:00:00.000Z'

beforeAll(async () => {
  await server.listen()
  database = (await worker.getEnv()).DB
  const baseline = '0055_d1_name_cutover_clean_rebuild_v2.sql'
  await database.batch(
    unstable_splitSqlQuery(
      readFileSync(
        new URL(`../../db/baselines/${baseline}`, import.meta.url),
        'utf8',
      ),
    )
      .filter((statement) => !/^\s*PRAGMA/iu.test(statement))
      .map((statement) => database.prepare(statement)),
  )
  for (const name of readdirSync(
    new URL('../../db/migrations/', import.meta.url),
  ).sort()) {
    if (name <= baseline || !name.endsWith('.sql')) continue
    await database.batch(
      unstable_splitSqlQuery(
        readFileSync(
          new URL(`../../db/migrations/${name}`, import.meta.url),
          'utf8',
        ),
      ).map((statement) => database.prepare(statement)),
    )
  }
})

afterAll(async () => {
  await server.close()
})

async function applyOutsideViewerMigration() {
  const migration = readFileSync(
    new URL(
      '../../db/migrations/0139_outside_audience_viewers.sql',
      import.meta.url,
    ),
    'utf8',
  )
  await database.batch(
    unstable_splitSqlQuery(migration).map((statement) =>
      database.prepare(statement),
    ),
  )
}

async function audience(projectId: string) {
  const { results } = await database
    .prepare(
      'SELECT email, role, updated_at FROM project_share_defaults WHERE project_container_id = ? ORDER BY email',
    )
    .bind(projectId)
    .all<{ email: string; role: string; updated_at: string }>()
  return results
}

test('the migration makes audience entries of people from other workspaces viewers and leaves everyone else alone', async () => {
  const workspaces = [
    ['home-ws', 'example.com'],
    ['other-ws', 'other.example'],
    ['personal-ws', null],
  ] as const
  const users = [
    ['teammate', 'teammate@example.com', 'home-ws', 'human'],
    ['alias', 'alias@secondary.example', 'home-ws', 'human'],
    ['client', 'client@other.example', 'other-ws', 'human'],
    ['dual-home', 'dual@partner.example', 'home-ws', 'human'],
    ['dual-other', 'Dual@Partner.example', 'other-ws', 'human'],
    ['former', 'former@example.com', 'personal-ws', 'human'],
    ['builder', 'builder@bots.artifactshare.invalid', 'home-ws', 'bot'],
  ] as const
  const projects = [
    ['proj-home', 'home-ws', 'teammate'],
    ['proj-personal', 'personal-ws', 'former'],
  ] as const
  const entries = [
    ['proj-home', 'teammate@example.com', 'contributor'],
    ['proj-home', 'alias@secondary.example', 'manager'],
    ['proj-home', 'CLIENT@other.example', 'manager'],
    ['proj-home', 'dual@partner.example', 'contributor'],
    ['proj-home', 'former@example.com', 'contributor'],
    ['proj-home', 'builder@bots.artifactshare.invalid', 'contributor'],
    ['proj-home', 'guest@client.example', 'contributor'],
    ['proj-home', 'new@example.com', 'manager'],
    ['proj-personal', 'teammate@example.com', 'contributor'],
    ['proj-personal', 'former@example.com', 'manager'],
    ['proj-personal', 'client@other.example', 'viewer'],
  ] as const
  await database.batch([
    ...workspaces.map(([id, hd]) =>
      database
        .prepare(
          "INSERT INTO workspaces (id, hd, name, plan, created_at) VALUES (?, ?, ?, 'team', ?)",
        )
        .bind(id, hd, id, at),
    ),
    ...users.map(([id, email, workspaceId, kind]) =>
      database
        .prepare(
          'INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id, kind) VALUES (?, ?, 1, ?, ?, ?, ?, ?)',
        )
        .bind(id, email, id, at, at, workspaceId, kind),
    ),
    ...projects.map(([id, workspaceId, creator]) =>
      database
        .prepare(
          "INSERT INTO artifact_containers (id, workspace_id, kind, created_by_id, name, created_at, updated_at) VALUES (?, ?, 'project', ?, ?, ?, ?)",
        )
        .bind(id, workspaceId, creator, id, at, at),
    ),
    ...entries.map(([projectId, email, role], index) =>
      database
        .prepare(
          'INSERT INTO project_share_defaults (id, project_container_id, email, role, created_by_id, created_at, updated_at) VALUES (?, ?, ?, ?, NULL, ?, ?)',
        )
        .bind(`entry-${index}`, projectId, email, role, at, edited),
    ),
  ])

  await applyOutsideViewerMigration()

  const expected = {
    'proj-home': [
      ['CLIENT@other.example', 'viewer'],
      ['alias@secondary.example', 'manager'],
      ['builder@bots.artifactshare.invalid', 'contributor'],
      ['dual@partner.example', 'contributor'],
      ['former@example.com', 'viewer'],
      ['guest@client.example', 'contributor'],
      ['new@example.com', 'manager'],
      ['teammate@example.com', 'contributor'],
    ],
    'proj-personal': [
      ['client@other.example', 'viewer'],
      ['former@example.com', 'manager'],
      ['teammate@example.com', 'viewer'],
    ],
  }
  for (const [projectId, rows] of Object.entries(expected)) {
    expect(await audience(projectId)).toEqual(
      rows.map(([email, role]) => ({ email, role, updated_at: edited })),
    )
  }

  await applyOutsideViewerMigration()
  expect(await audience('proj-home')).toEqual(
    expected['proj-home'].map(([email, role]) => ({
      email,
      role,
      updated_at: edited,
    })),
  )

  const listed = await listProjectShareDefaults(
    createDb(database),
    'home-ws',
    'proj-home',
    'example.com',
  )
  expect(
    Object.fromEntries(
      listed.map(({ email, role, outside }) => [email, [role, outside]]),
    ),
  ).toEqual(
    Object.fromEntries(
      [
        ['CLIENT@other.example', 'viewer', true],
        ['alias@secondary.example', 'manager', false],
        ['builder@bots.artifactshare.invalid', 'contributor', false],
        ['dual@partner.example', 'contributor', false],
        ['former@example.com', 'viewer', true],
        ['guest@client.example', 'viewer', true],
        ['new@example.com', 'manager', false],
        ['teammate@example.com', 'contributor', false],
      ].map(([email, role, outside]) => [email, [role, outside]]),
    ),
  )
})
