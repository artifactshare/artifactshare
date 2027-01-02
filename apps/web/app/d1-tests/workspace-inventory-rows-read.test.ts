import { afterAll, beforeAll, expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({
  env: { ['BETTER_AUTH_' + 'SECRET']: 'd1-test-secret-with-enough-entropy' },
}))

import { loadWorkspaceInventoryProjectsPage } from '~/modules/membership'
import { createDb } from '../services/db.server'
import { applyD1MigrationsWithBaselineColumns } from '../test/d1-baseline-columns'
import { measuring } from '../test/d1-rows-read'
import { createD1TestServer, d1TestWorker } from '../test/d1-test-server'

const server = createD1TestServer()
const worker = d1TestWorker(server)
let database: D1Database

const at = '2026-12-13T00:00:00.000Z'
const PROJECTS = 60
const PROJECT_ARTIFACTS = 1500
const VERSIONS_PER_ARTIFACT = 5
const HOME_ARTIFACTS = 4000

async function seedArtifacts(prefix: string, count: number, container: string) {
  await database.batch([
    database.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${count - 1})
       INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, created_at, updated_at, container_id)
       SELECT '${prefix}' || i, 'ws', 'owner', 'Artifact', 'markdown_page', 'workspace', '${at}', '${at}', ${container} FROM n`,
    ),
    database.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${VERSIONS_PER_ARTIFACT})
       INSERT INTO versions (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, number)
       SELECT s.id || '-' || n.i, s.id, 'markdown_page', 'published', '/note.md', s.id || '-' || n.i, 10, 'sha', 'owner', '${at}', n.i
       FROM shareables s, n WHERE s.id GLOB '${prefix}[0-9]*'`,
    ),
  ])
}

async function loadMeasured() {
  const { db, counter } = measuring(database)
  const measured = createDb(db)
  const page = await loadWorkspaceInventoryProjectsPage(measured, 'ws', 1)
  await measured.destroy()
  return { page, rowsRead: counter.rowsRead }
}

beforeAll(async () => {
  await server.listen()
  database = await applyD1MigrationsWithBaselineColumns(worker)
  await database.batch([
    database.prepare(
      `INSERT INTO workspaces (id, name, plan, created_at) VALUES ('ws', 'Workspace', 'team', '${at}')`,
    ),
    database.prepare(
      `INSERT INTO users (id, email, email_verified, name, workspace_id, google_sub, created_at, updated_at)
       VALUES ('owner', 'owner@example.test', 1, 'Owner', 'ws', 'owner', '${at}', '${at}')`,
    ),
    database.prepare(
      `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${PROJECTS - 1})
       INSERT INTO artifact_containers (id, workspace_id, kind, name, created_by_id, created_at, updated_at)
       SELECT 'project-' || i, 'ws', 'project', 'Project ' || i, 'owner', '${at}', '${at}' FROM n`,
    ),
    database.prepare(
      `INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, name, created_at, updated_at)
       VALUES ('home', 'ws', 'inbox', 'owner', 'Home', '${at}', '${at}')`,
    ),
  ])
  await seedArtifacts('p', PROJECT_ARTIFACTS, `'project-' || (i % ${PROJECTS})`)
})

afterAll(async () => {
  await server.close()
})

test('the project inventory reads each project artifact and version about once, whatever the workspace holds elsewhere', async () => {
  const before = await loadMeasured()
  await seedArtifacts('h', HOME_ARTIFACTS, `'home'`)
  const after = await loadMeasured()
  console.info(
    'workspace_inventory_projects_d1_rows_read',
    JSON.stringify({ before: before.rowsRead, after: after.rowsRead }),
  )
  expect(after.page).toEqual(before.page)
  expect(after.page.total).toBe(PROJECTS)
  expect(after.page.projects[0]).toMatchObject({
    artifactCount: 25,
    sizeBytes: 25 * VERSIONS_PER_ARTIFACT * 10,
  })
  expect(after.rowsRead).toBe(before.rowsRead)
  expect(after.rowsRead).toBeLessThan(
    2 * PROJECT_ARTIFACTS * (1 + VERSIONS_PER_ARTIFACT),
  )
})
