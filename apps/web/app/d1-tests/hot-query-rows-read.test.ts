import { McpServer } from '@modelcontextprotocol/server'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({
  env: {
    APP_ENV: 'production',
    ['BETTER_AUTH_' + 'SECRET']: 'd1-test-secret-with-enough-entropy',
  },
}))

import { nowIso } from '~/lib/datetime'
import {
  findProjectPage,
  listProjectsForIndex,
  listSharedProjects,
  suggestProjects,
} from '~/modules/organize'
import { sessionUser } from '~/test/auth-fixtures'
import { createDb, type Db } from '../services/db.server'
import {
  listFeedEvents,
  listProjectViewRanking,
} from '../services/events.server'
import { suggestRecipients } from '../services/recipient-suggestions.server'
import { registerArtifactResource } from '../services/mcp/artifact-resource.server'
import { skillCatalog } from '../services/skill/skill-catalog.server'
import { applyD1MigrationsWithBaselineColumns } from '../test/d1-baseline-columns'
import { measuring } from '../test/d1-rows-read'
import { createD1TestServer, d1TestWorker } from '../test/d1-test-server'

const server = createD1TestServer()
const worker = d1TestWorker(server)
let database: D1Database

const DAY = 86_400_000
const start = Date.now()
const ago = (days: number) => new Date(start - days * DAY).toISOString()
const numbers = (count: number) =>
  `WITH RECURSIVE n(i) AS (SELECT 0 UNION ALL SELECT i + 1 FROM n WHERE i < ${count - 1})`

const viewer = sessionUser({
  id: 'ws-owner',
  email: 'ws-owner@example.test',
  workspaceId: 'ws',
  selfUploadEnabled: true,
})

async function seedWorkspace(id: string) {
  await database.batch([
    database.prepare(
      `INSERT INTO workspaces (id, name, plan, created_at) VALUES ('${id}', '${id}', 'team', '${ago(400)}')`,
    ),
    ...['owner', 'mate'].flatMap((name) => [
      database.prepare(
        `INSERT INTO users (id, email, email_verified, name, workspace_id, google_sub, created_at, updated_at)
         VALUES ('${id}-${name}', '${id}-${name}@example.test', 1, '${name}', '${id}', '${id}-${name}', '${ago(400)}', '${ago(400)}')`,
      ),
      database.prepare(
        `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
         VALUES ('${id}', '${id}-${name}', 'member', 'active', '${ago(400)}', '${ago(400)}') ON CONFLICT DO NOTHING`,
      ),
    ]),
    ...['project', 'other-project'].map((name) =>
      database.prepare(
        `INSERT INTO artifact_containers (id, workspace_id, kind, name, base_visibility, created_by_id, created_at, updated_at)
         VALUES ('${id}-${name}', '${id}', 'project', '${name}', 'workspace', '${id}-owner', '${ago(400)}', '${ago(400)}')`,
      ),
    ),
  ])
}

async function seedFiles(
  workspace: string,
  container: string,
  prefix: string,
  count: number,
  views: number,
  viewedDaysAgo: number,
) {
  await database.batch([
    database.prepare(
      `${numbers(count)}
       INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, created_at, updated_at, activity_at, container_id, current_version_id)
       SELECT '${prefix}' || i, '${workspace}', '${workspace}-' || CASE i % 2 WHEN 0 THEN 'owner' ELSE 'mate' END,
         'File ' || i, 'markdown_page', 'workspace', t, t, t, '${workspace}-${container}', '${prefix}' || i || '-v2'
       FROM (SELECT i, strftime('%Y-%m-%dT%H:%M:%fZ', '${ago(300)}', '+' || i || ' seconds') AS t FROM n)`,
    ),
    database.prepare(
      `INSERT INTO versions (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, published_at, number)
       SELECT s.id || '-v' || v.value, s.id, 'markdown_page', 'published', '/note.md', s.id || v.value, 10, 'sha', s.owner_user_id, s.created_at, s.created_at, v.value
       FROM shareables s, json_each('[1,2]') v WHERE s.id GLOB '${prefix}[0-9]*'`,
    ),
    database.prepare(
      `${numbers(views)}
       INSERT INTO activities (id, workspace_id, type, shareable_id, actor_user_id, created_at)
       SELECT s.id || '-view-' || n.i, s.workspace_id, 'artifact_viewed', s.id, '${workspace}-mate',
         strftime('%Y-%m-%dT%H:%M:%fZ', '${ago(viewedDaysAgo)}', '-' || n.i || ' seconds')
       FROM shareables s, n WHERE s.id GLOB '${prefix}[0-9]*'`,
    ),
  ])
}

async function seedShares(workspace: string, count: number, guest: string) {
  const now = ago(1)
  await database.batch([
    database.prepare(
      `${numbers(count)}
       INSERT INTO artifact_containers (id, workspace_id, kind, name, base_visibility, created_by_id, created_at, updated_at)
       SELECT '${workspace}-shared-' || i, '${workspace}', 'project', 'Project ' || i, 'private', '${workspace}-owner', '${now}', '${now}' FROM n`,
    ),
    database.prepare(
      `${numbers(count)}
       INSERT INTO project_share_defaults (id, project_container_id, email, created_by_id, created_at, updated_at)
       SELECT '${workspace}-share-' || i, '${workspace}-shared-' || i, '${guest}', '${workspace}-owner', '${now}', '${now}' FROM n`,
    ),
    database.prepare(
      `INSERT INTO shareable_grants (shareable_id, granted_email, granted_at, granted_by)
       SELECT id, 'guest-' || id || '@example.test', '${now}', '${workspace}-owner'
       FROM shareables WHERE workspace_id = '${workspace}' ORDER BY id LIMIT ${count}`,
    ),
  ])
}

async function measured<T>(read: (db: Db) => Promise<T>) {
  const { db: source, counter } = measuring(database)
  const db = createDb(source)
  const result = await read(db)
  await db.destroy()
  return { result, rowsRead: counter.rowsRead, statements: counter.statements }
}

const reads = {
  'MCP resources/list': async (db: Db) => {
    const { resourceTemplate } = registerArtifactResource(
      new McpServer({ name: 'test', version: '1' }),
      {
        identity: {
          userId: viewer.id,
          clientId: null,
          scopes: [],
          mode: 'dev',
        },
        readOnly: false,
        skillsEnabled: false,
        db,
        executionContext: {} as ExecutionContext,
        baseUrl: 'https://artifactshare.com',
        rateLimiters: { perUser: null, perWorkspace: null },
      },
    )
    const listed = await resourceTemplate.listCallback!({} as never)
    return listed.resources.map((resource) => resource.uri)
  },
  'skill catalog': async (db: Db) =>
    (await skillCatalog(db, { user: viewer, agent: null })).skills.map(
      (skill) => [skill.id, skill.madeCount],
    ),
  'project view ranking': async (db: Db) =>
    await listProjectViewRanking(db, {
      project: (await findProjectPage(db, viewer, 'ws-project'))!.access,
      now: nowIso(),
    }),
  'project activity': async (db: Db) =>
    (
      await listFeedEvents(db, {
        user: viewer,
        slice: 'project',
        project: (await findProjectPage(db, viewer, 'ws-project'))!.access,
        timeZone: 'UTC',
        targetRows: 20,
        maxRawEvents: 200,
      })
    ).rows,
  'project index': async (db: Db) =>
    (await listProjectsForIndex(db, viewer)).map((project) => project.id),
  'project suggestions': async (db: Db) =>
    await suggestProjects(db, viewer.id, 'proj'),
  'shared projects': async (db: Db) =>
    (await listSharedProjects(db, viewer)).map((project) => project.id),
  'recipient suggestions': async (db: Db) =>
    await suggestRecipients(db, viewer, { kind: 'upload' }, 'guest', []),
} satisfies Record<string, (db: Db) => Promise<unknown>>

beforeAll(async () => {
  await server.listen()
  database = await applyD1MigrationsWithBaselineColumns(worker)
  await seedWorkspace('ws')
  await seedFiles('ws', 'project', 'p', 60, 10, 2)
  await seedShares('ws', 3, 'guest@example.test')
  await seedWorkspace('partner')
  await seedShares('partner', 3, viewer.email)
  await database.batch([
    database.prepare(
      `INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, created_at, updated_at, activity_at, container_id, current_version_id)
       VALUES ('skill', 'ws', 'ws-owner', 'report', 'skill', 'workspace', '${ago(300)}', '${ago(300)}', '${ago(300)}', 'ws-project', 'skill-v1')`,
    ),
    database.prepare(
      `INSERT INTO versions (id, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, published_at, number)
       VALUES ('skill-v1', 'skill', 'skill', 'published', '/SKILL.md', 'skill', 10, 'sha', 'ws-owner', '${ago(300)}', '${ago(300)}', 1)`,
    ),
    database.prepare(
      `INSERT INTO skill_versions (version_id, name, description, folder_sha256) VALUES ('skill-v1', 'report', 'Reports.', 'sha')`,
    ),
    database.prepare(
      `INSERT INTO version_skills (version_id, skill_shareable_id, skill_version_id, source)
       SELECT id, 'skill', 'skill-v1', 'read' FROM versions WHERE shareable_id GLOB 'p[0-9]*' AND number = 2`,
    ),
  ])
})

afterAll(async () => {
  await server.close()
})

const measureAll = async () =>
  Object.fromEntries(
    await Promise.all(
      Object.entries(reads).map(
        async ([name, read]) => [name, await measured<unknown>(read)] as const,
      ),
    ),
  )

test('a hot read costs the same however many files and views others add', async () => {
  const before = await measureAll()
  await seedWorkspace('elsewhere')
  await seedFiles('elsewhere', 'project', 'e', 1500, 10, 2)
  await seedShares('elsewhere', 300, 'stranger@example.test')
  const elsewhere = await measureAll()
  await seedFiles('ws', 'other-project', 'o', 1500, 10, 2)
  const nextDoor = await measureAll()

  for (const name of Object.keys(reads)) {
    const queries = JSON.stringify(elsewhere[name]!.statements)
    expect(before[name]!.result, name).not.toEqual([])
    expect(elsewhere[name]!.result, name).toEqual(before[name]!.result)
    expect(elsewhere[name]!.rowsRead, `${name}: ${queries}`).toBe(
      before[name]!.rowsRead,
    )
  }
  for (const name of [
    'skill catalog',
    'project view ranking',
    'project activity',
  ] as const)
    expect(nextDoor[name]!.rowsRead, name).toBe(before[name]!.rowsRead)
  const listed = nextDoor['MCP resources/list']!
  expect(listed.result).toHaveLength(50)
  expect(listed.rowsRead).toBeLessThan(30 * 50)
})
