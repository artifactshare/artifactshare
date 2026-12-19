import { fileURLToPath } from 'node:url'
import type { ResourceTemplate } from '@modelcontextprotocol/server'
import { createTestHarness } from 'wrangler'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({
  env: { ['BETTER_AUTH_' + 'SECRET']: 'd1-test-secret-with-enough-entropy' },
}))

import type { SessionUser } from '../lib/user'
import type { DB } from '../types/db'
import type { Kysely } from 'kysely'
import { createDb } from '../services/db.server'
import { applyD1MigrationsWithBaselineColumns } from '../test/d1-baseline-columns'
import { resolveCliCandidates } from '../services/cli/cli-resolve.server'
import { listFeedEvents } from '../services/events.server'
import {
  listMyArtifactsLimited,
  listRecentArtifactsLimited,
} from '../services/home/home.server'
import { registerArtifactResource } from '../services/mcp/artifact-resource.server'
import { searchPalette } from '../services/search/search-palette.server'
import { recording, unboundedShareableReads } from '../test/shareable-read-plan'

const server = createTestHarness({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  workers: [{ configPath: '../sandbox/wrangler.jsonc' }],
})
const worker = server.getWorker<{ DB: D1Database }>()
let database: D1Database

const at = '2026-09-01T00:00:00.000Z'
const now = '2026-09-02T00:00:00.000Z'

function sessionUser(id: string, email: string, workspaceId: string) {
  return {
    id,
    email,
    emailVerified: true,
    name: id,
    image: null,
    workspaceId,
    hd: null,
    msTenantId: null,
    locale: null,
    kind: 'human',
  } satisfies SessionUser
}
const member = sessionUser('wl-member', 'member@example.test', 'wl-a')
const outsider = sessionUser('wl-outsider', 'outsider@example.test', 'wl-b')

const FILES = [
  ['wl00000001', 'workspace', 'wl-host'],
  ['wl00000002', 'project', 'wl-host'],
  ['wl00000003', 'private', 'wl-host'],
  ['wl00000004', 'link', 'wl-host'],
  ['wl00000005', 'link', 'wl-host'],
  ['wl00000006', 'private', 'wl-member'],
] as const

beforeAll(async () => {
  await server.listen()
  database = await applyD1MigrationsWithBaselineColumns(worker)
  await database.batch([
    database.prepare(
      `INSERT INTO workspaces (id, name, plan, link_sharing_enabled, created_at)
       VALUES ('wl-a', 'A', 'free', 1, '${at}'), ('wl-b', 'B', 'free', 1, '${at}')`,
    ),
    database.prepare(
      `INSERT INTO users (id, email, email_verified, name, workspace_id, google_sub, created_at, updated_at)
       VALUES ('wl-host', 'host@example.test', 1, 'Host', 'wl-a', 'wl-host', '${at}', '${at}'),
              ('wl-member', 'member@example.test', 1, 'Member', 'wl-a', 'wl-member', '${at}', '${at}'),
              ('wl-outsider', 'outsider@example.test', 1, 'Outsider', 'wl-b', 'wl-outsider', '${at}', '${at}')`,
    ),
    database.prepare(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
       VALUES ('wl-a', 'wl-host', 'owner', 'active', '${at}', '${at}'),
              ('wl-a', 'wl-member', 'member', 'active', '${at}', '${at}'),
              ('wl-b', 'wl-outsider', 'owner', 'active', '${at}', '${at}')`,
    ),
    database.prepare(
      `INSERT INTO artifact_containers (id, workspace_id, kind, name, base_visibility, created_by_id, created_at, updated_at)
       VALUES ('wl-project', 'wl-a', 'project', 'Project', 'workspace', 'wl-host', '${at}', '${at}'),
              ('wl-filler', 'wl-a', 'project', 'Filler', 'workspace', 'wl-host', '${at}', '${at}')`,
    ),
    database.prepare(
      `INSERT INTO project_share_defaults (id, project_container_id, email, role, created_by_id, created_at, updated_at)
       VALUES ('wl-audience', 'wl-project', 'OUTSIDER@example.test', 'viewer', 'wl-host', '${at}', '${at}')`,
    ),
    database.prepare(
      `INSERT INTO project_members (container_id, user_id, joined_at, last_seen_at)
       VALUES ('wl-project', 'wl-member', '${at}', '${at}'),
              ('wl-project', 'wl-outsider', '${at}', '${at}')`,
    ),
    ...FILES.map(([id, visibility, owner]) =>
      database
        .prepare(
          `INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, container_id, created_at, updated_at, activity_at)
           VALUES (?, 'wl-a', ?, ?, 'html_page', ?, 'wl-project', ?, ?, ?)`,
        )
        .bind(id, owner, id, visibility, now, now, now),
    ),
    database.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 500)
      INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, container_id, created_at, updated_at, activity_at)
      SELECT printf('wf%08d', x), 'wl-a', 'wl-host', 'Filler', 'html_page', 'workspace', 'wl-filler', '${at}', '${at}', '${at}' FROM n`),
    database.prepare(
      `INSERT INTO shareable_grants (shareable_id, granted_email, granted_by, granted_at)
       VALUES ('wl00000005', 'outsider@example.test', 'wl-host', '${at}')`,
    ),
    database.prepare(
      `INSERT INTO versions (id, number, shareable_id, artifact_kind, status, entrypoint_path, r2_key, size_bytes, sha256, created_by_id, created_at, published_at)
       SELECT 'v-' || id, 1, id, 'html_page', 'published', '/index.html', 'r2-' || id, 10, 'sha', owner_user_id, '${now}', '${now}'
       FROM shareables WHERE container_id = 'wl-project'`,
    ),
    database.prepare(
      `UPDATE shareables SET current_version_id = 'v-' || id WHERE container_id = 'wl-project'`,
    ),
    database.prepare(
      `INSERT INTO activities (id, workspace_id, type, shareable_id, actor_user_id, subject_id, created_at)
       SELECT 'created-' || id, 'wl-a', 'artifact_created', id, owner_user_id, 'created-' || id, '${now}'
       FROM shareables WHERE container_id = 'wl-project'`,
    ),
    database.prepare(
      `INSERT INTO shareable_viewer_recency (shareable_id, viewer_user_id, first_viewed_at, last_viewed_at, viewed_title)
       SELECT s.id, u.id, '${now}', '${now}', s.id
       FROM shareables s CROSS JOIN users u
       WHERE s.container_id = 'wl-project' AND u.id IN ('wl-member', 'wl-outsider')`,
    ),
  ])
})

afterAll(async () => {
  await server.close()
})

async function mcpList(db: Kysely<DB>, user: SessionUser) {
  let template: ResourceTemplate | undefined
  registerArtifactResource(
    {
      registerResource: (_name: string, value: ResourceTemplate) => {
        template ??= value
        return {}
      },
    } as never,
    {
      identity: { userId: user.id, clientId: null, scopes: [], mode: 'dev' },
      skillsEnabled: false,
      skillsExtensionEnabled: false,
      db,
      executionContext: {} as ExecutionContext,
      baseUrl: 'https://app.example.test',
      rateLimiters: { perUser: null, perWorkspace: null },
    },
  )
  const result = await template!.listCallback!({} as never)
  return result.resources.map((resource) => String(resource.title))
}

async function workspaceLists(user: SessionUser) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(now))
  const { database: recorded, statements } = recording(database)
  const db = createDb(recorded)
  const sorted = (ids: string[]) =>
    [...new Set(ids.filter((id) => id.startsWith('wl')))].sort()
  const feed = async (slice: 'all' | 'mine') =>
    (
      await listFeedEvents(db, {
        user,
        slice,
        timeZone: 'UTC',
        targetRows: 50,
        maxRawEvents: 100,
      })
    ).rows
  const resolved: string[] = []
  for (const [id] of FILES) {
    const result = await resolveCliCandidates(db, user, id)
    if (result.candidates.some((c) => c.kind === 'artifact' && c.id === id))
      resolved.push(id)
  }
  const palette = await searchPalette(db, user, 'wl0', now)
  const lists = {
    feedAll: sorted((await feed('all')).map((row) => row.shareableId)),
    feedMineAdditions: (await feed('mine')).reduce(
      (total, row) => total + (row.addCount ?? 1),
      0,
    ),
    recents: sorted(
      (await listRecentArtifactsLimited(db, user, 50))
        .filter((row) => row.visible)
        .map((row) => row.id),
    ),
    ownFiles: sorted(
      (await listMyArtifactsLimited(db, user.id, user.workspaceId, 50)).map(
        (row) => row.id,
      ),
    ),
    paletteOwn: sorted(palette.ownFiles.map((row) => row.id)),
    paletteRecent: sorted(palette.recent.map((row) => row.id)),
    resolve: sorted(resolved),
    mcp: sorted(await mcpList(db, user)),
  }
  vi.useRealTimers()
  return { lists, statements }
}

const BOUNDED_WORKSPACE_READ =
  /^SEARCH \w+ USING (?:COVERING )?INDEX \w+ \((?:id|container_id|workspace_id|owner_user_id)=/u

describe('workspace and global lists on D1', () => {
  it('a member sees what canListSql lists in their workspace, and MCP keeps out link files', async () => {
    const { lists, statements } = await workspaceLists(member)
    expect(lists).toEqual({
      feedAll: [
        'wl00000001',
        'wl00000002',
        'wl00000004',
        'wl00000005',
        'wl00000006',
      ],
      feedMineAdditions: 4,
      recents: [
        'wl00000001',
        'wl00000002',
        'wl00000004',
        'wl00000005',
        'wl00000006',
      ],
      ownFiles: ['wl00000006'],
      paletteOwn: ['wl00000006'],
      paletteRecent: [
        'wl00000001',
        'wl00000002',
        'wl00000004',
        'wl00000005',
        'wl00000006',
      ],
      resolve: [
        'wl00000001',
        'wl00000002',
        'wl00000004',
        'wl00000005',
        'wl00000006',
      ],
      mcp: ['wl00000001', 'wl00000002', 'wl00000006'],
    })
    const plan = await unboundedShareableReads(
      database,
      statements,
      BOUNDED_WORKSPACE_READ,
    )
    expect(plan.reads).toBeGreaterThan(0)
    expect(plan.unbounded).toEqual([])
  })

  it('an outside audience member gets the unsent link file only in recents, where they opened it', async () => {
    const { lists, statements } = await workspaceLists(outsider)
    expect(lists).toEqual({
      feedAll: [],
      feedMineAdditions: 2,
      recents: ['wl00000002', 'wl00000004', 'wl00000005'],
      ownFiles: [],
      paletteOwn: [],
      paletteRecent: ['wl00000002', 'wl00000004', 'wl00000005'],
      resolve: [],
      mcp: ['wl00000002', 'wl00000005'],
    })
    const plan = await unboundedShareableReads(
      database,
      statements,
      BOUNDED_WORKSPACE_READ,
    )
    expect(plan.reads).toBeGreaterThan(0)
    expect(plan.unbounded).toEqual([])
  })

  it('flags a workspace read that no index bounds', async () => {
    const plan = await unboundedShareableReads(
      database,
      [
        {
          sql: 'SELECT id FROM shareables WHERE visibility = ?',
          params: ['link'],
        },
        {
          sql: 'SELECT e.id FROM activities e JOIN (SELECT * FROM shareables ORDER BY activity_at LIMIT 10) s ON s.id = e.shareable_id',
          params: [],
        },
      ],
      BOUNDED_WORKSPACE_READ,
    )
    expect(plan.unbounded).toEqual([
      expect.stringMatching(/^SCAN shareables\b/u),
      expect.stringMatching(/^SCAN shareables\b/u),
      expect.stringMatching(/^(?:MATERIALIZE|CO-ROUTINE)/u),
    ])
  })
})
