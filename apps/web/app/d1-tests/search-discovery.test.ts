import { Kysely } from 'kysely'
import { D1Dialect } from 'kysely-d1'
import {
  createD1TestServer,
  d1TestWorker,
  D1_MIGRATIONS,
} from '../test/d1-test-server'
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import { d1CompatibilityPlugin } from '~/lib/d1-compatibility.server'
import type { DB } from '~/types/db'
import {
  buildCandidateDiscoveryQuery,
  buildSuggestionSourceQueries,
  buildSuggestionOwnersQuery,
  SUGGESTION_SOURCE_LIMIT,
  loadDiscoveryViewer,
} from '~/services/search/search-discovery.server'
import { searchVisibilitySources } from '~/services/search/search-visibility.server'
import { recording, unboundedShareableReads } from '../test/shareable-read-plan'

vi.mock('cloudflare:workers', () => ({ env: {} }))
const server = createD1TestServer()
const worker = d1TestWorker(server)
let binding: D1Database
let db: Kysely<DB>
const now = '2026-09-15T00:00:00.000Z'
const ids = Array.from({ length: 2000 }, (_, i) => `candidate-${i + 1}`)
const input = {
  viewerUserId: 'viewer',
  workspaceId: 'source',
  candidateIds: ids,
  now,
}

beforeAll(async () => {
  await server.listen()
  await worker.applyD1Migrations('DB', D1_MIGRATIONS)
  binding = (await worker.getEnv()).DB
  db = new Kysely<DB>({
    dialect: new D1Dialect({ database: binding }),
    plugins: [d1CompatibilityPlugin],
  })
  await binding.batch([
    binding.prepare(
      "INSERT INTO workspaces (id,name,link_sharing_enabled,created_at) VALUES ('source','Source',1,'2026-01-01')",
    ),
    binding.prepare(
      "INSERT INTO users (id,email,email_verified,name,workspace_id,google_sub,created_at,updated_at) VALUES ('viewer','viewer@example.com',1,'Viewer','source','discovery-viewer','2026-01-01','2026-01-01'), ('owner','owner@example.com',1,'Owner','source','discovery-owner','2026-01-01','2026-01-01')",
    ),
    binding.prepare(
      "INSERT INTO artifact_containers (id,workspace_id,kind,name,base_visibility,created_by_id,created_at,updated_at) VALUES ('project','source','project','Project','private','owner','2026-01-01','2026-01-01')",
    ),
    binding.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<2000)
      INSERT INTO shareables (id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_at,updated_at,activity_at)
      SELECT 'candidate-'||x,'source','viewer','File','html_page','private','project','${now}','${now}','${now}' FROM n`),
  ])
})
afterAll(async () => {
  await db?.destroy()
  await server.close()
})

it('uses ID lookups with all filters', async () => {
  for (const filters of [
    {},
    { ownerUserId: 'viewer' },
    { ownerUserIds: ['viewer', 'owner'] },
    { location: { kind: 'home' as const } },
    {
      ownerUserIds: ['viewer'],
      location: { kind: 'project' as const, id: 'project' },
    },
    { containerId: 'project' },
    { date: { field: 'updated' as const, from: new Date(now) } },
    { date: { field: 'viewed' as const, to: new Date(now) } },
    { ownerUserId: 'viewer', containerId: 'project', includeArchived: true },
  ]) {
    const query = buildCandidateDiscoveryQuery(
      db,
      'viewer',
      { ...input, ...filters },
      now,
    ).compile()
    expect(query.parameters.length).toBeLessThanOrEqual(100)
    expect(
      query.parameters.filter((value) => value === JSON.stringify(ids)),
    ).toHaveLength(1)
    const plan = await binding
      .prepare(`EXPLAIN QUERY PLAN ${query.sql}`)
      .bind(...query.parameters)
      .all<{ detail: string }>()
    const access = plan.results
      .filter((row) => /(?:SEARCH|SCAN) shareables\b/.test(row.detail))
      .map((row) => row.detail)
    expect(access).toHaveLength(1)
    expect(access[0]).toMatch(
      /SEARCH shareables USING INDEX sqlite_autoindex_shareables_1 \(id=\?\)/,
    )
    expect(access[0]).not.toMatch(/SCAN|workspace/)
  }
})

it('bounds real D1 reads for 2000 ownership, direct/project, link and denied candidates despite unrelated rows', async () => {
  const query = buildCandidateDiscoveryQuery(db, 'viewer', input, now).compile()
  const baseline = await binding
    .prepare(query.sql)
    .bind(...query.parameters)
    .all()
  expect(baseline.results).toHaveLength(2000)
  await binding
    .prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<12000)
    INSERT INTO shareables (id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_at,updated_at)
    SELECT 'unrelated-'||x,'source','owner','Unrelated','html_page','private','project','${now}','${now}' FROM n`)
    .run()
  const identity = await binding
    .prepare(
      "SELECT id,workspace_id,email,email_verified FROM users WHERE id='viewer'",
    )
    .all()
  for (const workload of [
    'ownership',
    'direct',
    'project',
    'member',
    'base',
    'link',
    'denied',
  ]) {
    if (workload === 'direct') {
      await binding.batch([
        binding.prepare(
          "UPDATE shareables SET owner_user_id='owner' WHERE id LIKE 'candidate-%'",
        ),
        binding.prepare(
          `INSERT INTO shareable_grants (shareable_id, granted_email, granted_at, granted_by) SELECT id,'VIEWER@example.com','${now}','owner' FROM shareables WHERE id LIKE 'candidate-%'`,
        ),
      ])
    } else if (workload === 'project') {
      await binding.batch([
        binding.prepare('DELETE FROM shareable_grants'),
        binding.prepare(
          "UPDATE shareables SET visibility='project' WHERE id LIKE 'candidate-%'",
        ),
        binding.prepare(
          `INSERT INTO project_share_defaults (id,project_container_id,email,created_at,updated_at) VALUES ('grant','project','VIEWER@example.com','${now}','${now}')`,
        ),
      ])
    } else if (workload === 'member') {
      await binding.batch([
        binding.prepare('DELETE FROM project_share_defaults'),
        binding.prepare(
          "UPDATE artifact_containers SET created_by_id='viewer'",
        ),
        binding.prepare(
          `INSERT INTO project_members VALUES ('project','viewer','${now}','${now}')`,
        ),
      ])
    } else if (workload === 'base') {
      await binding.batch([
        binding.prepare('DELETE FROM project_members'),
        binding.prepare(
          "UPDATE artifact_containers SET created_by_id='owner',base_visibility='workspace'",
        ),
      ])
    } else if (workload === 'link') {
      await binding.batch([
        binding.prepare('DELETE FROM project_share_defaults'),
        binding.prepare(
          "UPDATE shareables SET visibility='link' WHERE id LIKE 'candidate-%'",
        ),
        binding.prepare(
          `INSERT INTO shareable_viewer_recency (shareable_id,viewer_user_id,first_viewed_at,last_viewed_at) SELECT id,'viewer','${now}','${now}' FROM shareables WHERE id LIKE 'candidate-%'`,
        ),
      ])
    } else if (workload === 'denied') {
      await binding.batch([
        binding.prepare('DELETE FROM shareable_viewer_recency'),
        binding.prepare(
          `UPDATE shareables SET link_suspended_at='${now}' WHERE id LIKE 'candidate-%'`,
        ),
      ])
    }
    const result = await binding
      .prepare(query.sql)
      .bind(...query.parameters)
      .all<{ id: string }>()
    expect(result.results.map((row) => row.id).sort()).toEqual(
      workload === 'denied' ? [] : [...ids].sort(),
    )
    const reads = result.meta.rows_read + identity.meta.rows_read
    expect(Number.isFinite(reads)).toBe(true)
    expect(reads, workload).toBeLessThanOrEqual(20000)
    if (workload === 'ownership')
      expect(result.meta.rows_read).toBe(baseline.meta.rows_read)
  }
  // An executable workspace-first fault must fail the same ID-plan witness.
  const faultySql = query.sql
    .replace(
      'from "shareables" where',
      'from "shareables" INDEXED BY shareables_workspace_visibility where',
    )
    .replace('+s.workspace_id', 's.workspace_id')
  const faultPlan = await binding
    .prepare(`EXPLAIN QUERY PLAN ${faultySql}`)
    .bind(...query.parameters)
    .all<{ detail: string }>()
  const faultAccess = faultPlan.results.find((row) =>
    /SEARCH shareables\b/.test(row.detail),
  )!.detail
  expect(() =>
    expect(faultAccess).toMatch(
      /SEARCH shareables USING INDEX sqlite_autoindex_shareables_1 \(id=\?\)/,
    ),
  ).toThrow()
  const fault = await binding
    .prepare(faultySql)
    .bind(...query.parameters)
    .all()
  expect(fault.results).toEqual([])
})

it('retains cutoff logs and cascades more than one bounded deletion batch', async () => {
  const { pruneSearchLogs } =
    await import('~/services/search/search-logs.server')
  await binding
    .prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<501)
    INSERT INTO search_logs(id,actor_id,created_at,query,filters_json,result_count,count_relation,tier,duration_ms,discoverable_count,source)
    SELECT 'expired-'||x,'viewer','2026-06-16T23:59:59.999Z','alpha','{}',0,'eq','all',1,0,'screen' FROM n`)
    .run()
  await binding
    .prepare(
      "INSERT INTO search_logs(id,actor_id,created_at,query,filters_json,result_count,count_relation,tier,duration_ms,discoverable_count,source) VALUES('cutoff','viewer','2026-06-17T00:00:00.000Z','alpha','{}',0,'eq','all',1,0,'screen')",
    )
    .run()
  await binding
    .prepare(
      "INSERT INTO search_opens(id,search_id,shareable_id,rank,opened_at) VALUES('open','expired-1','candidate-1',1,'2026-06-16T23:59:59.999Z')",
    )
    .run()
  expect(await pruneSearchLogs(db, '2026-06-17T00:00:00.000Z')).toBe(500)
  expect(await pruneSearchLogs(db, '2026-06-17T00:00:00.000Z')).toBe(1)
  expect(await db.selectFrom('search_logs').select('id').execute()).toEqual([
    { id: 'cutoff' },
  ])
  expect(await db.selectFrom('search_opens').selectAll().execute()).toEqual([])
})

it('bounds typeahead source reads before ranking as the discoverable domain grows', async () => {
  // Real D1 read counts witness source retrieval; six returned suggestions alone
  // would not detect an unbounded discovery scan.
  await binding.batch([
    binding.prepare(
      "UPDATE shareables SET owner_user_id='viewer',visibility='project'",
    ),
    binding.prepare(
      `INSERT OR IGNORE INTO project_members VALUES ('project','viewer','${now}','${now}')`,
    ),
    binding.prepare(
      `INSERT OR IGNORE INTO project_share_defaults (id,project_container_id,email,created_at,updated_at) VALUES ('suggest-default','project','viewer@example.com','${now}','${now}')`,
    ),
    binding.prepare(
      `INSERT OR IGNORE INTO shareable_grants (shareable_id, granted_email, granted_at, granted_by) SELECT id,'viewer@example.com','${now}','viewer' FROM shareables`,
    ),
    binding.prepare(
      `INSERT OR IGNORE INTO shareable_viewer_recency (shareable_id,viewer_user_id,first_viewed_at,last_viewed_at) SELECT id,'viewer','${now}','${now}' FROM shareables`,
    ),
  ])
  const viewer = (await loadDiscoveryViewer(db, 'viewer'))!
  const queries = buildSuggestionSourceQueries(db, viewer)
  const before: number[] = []
  for (const query of queries) {
    const compiled = query.compile()
    const result = await binding
      .prepare(compiled.sql)
      .bind(...compiled.parameters)
      .all()
    before.push(result.meta.rows_read)
  }
  await binding.batch([
    binding.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<8000)
      INSERT INTO shareables (id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_at,updated_at,activity_at)
      SELECT 'suggest-growth-'||x,'source','viewer','File','html_page','project','project','${now}','${now}','${now}' FROM n`),
    binding.prepare(
      `INSERT OR IGNORE INTO shareable_grants (shareable_id, granted_email, granted_at, granted_by) SELECT id,'viewer@example.com','${now}','viewer' FROM shareables`,
    ),
    binding.prepare(
      `INSERT OR IGNORE INTO shareable_viewer_recency (shareable_id,viewer_user_id,first_viewed_at,last_viewed_at) SELECT id,'viewer','${now}','${now}' FROM shareables`,
    ),
  ])
  for (const [i, query] of queries.entries()) {
    const compiled = query.compile()
    const result = await binding
      .prepare(compiled.sql)
      .bind(...compiled.parameters)
      .all()
    expect(result.results).toHaveLength(SUGGESTION_SOURCE_LIMIT)
    expect(result.meta.rows_read).toBe(before[i])
    // Removing the source bound must fail the same work assertion, even when
    // downstream ranking would still return six files.
    // Project sources also bound each project's merge input; remove both levels.
    const unbounded = query.clearLimit().compile()
    const fault = await binding
      .prepare(unbounded.sql.replaceAll('limit ?', 'limit -1'))
      .bind(
        ...unbounded.parameters.filter(
          (value) => value !== SUGGESTION_SOURCE_LIMIT,
        ),
      )
      .all()
    expect(() => expect(fault.meta.rows_read).toBe(before[i])).toThrow()
  }
})

it('denied index growth does not expand typeahead source reads', async () => {
  const viewer = (await loadDiscoveryViewer(db, 'viewer'))!
  await binding
    .prepare(
      "INSERT INTO artifact_containers(id,workspace_id,kind,name,owner_user_id,created_by_id,created_at,updated_at) VALUES('denied-home','source','inbox','Home','owner','owner','2026-01-01','2026-01-01')",
    )
    .run()
  const queries = buildSuggestionSourceQueries(db, viewer, {}, now).map(
    (query) => query.compile(),
  )
  const before = []
  for (const query of queries)
    before.push(
      await binding
        .prepare(query.sql)
        .bind(...query.parameters)
        .all(),
    )
  await binding
    .prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<30000)
     INSERT INTO shareables(id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_at,updated_at,activity_at)
     SELECT 'denied-growth-'||x,'source','owner','File','html_page','private','denied-home','${now}','${now}','${now}' FROM n`)
    .run()
  for (const [i, query] of queries.entries()) {
    const after = await binding
      .prepare(query.sql)
      .bind(...query.parameters)
      .all()
    expect(after.results).toEqual(before[i]!.results)
    expect(after.meta.rows_read).toBe(before[i]!.meta.rows_read)
    expect(after.results.length).toBeLessThanOrEqual(2000)
  }
})

it('owner-name suggestions stop after three findable owners without sorting all matches', async () => {
  const viewer = (await loadDiscoveryViewer(db, 'viewer'))!
  const query = buildSuggestionOwnersQuery(
    db,
    viewer,
    { viewerUserId: 'viewer', now },
    'Owner',
  ).compile()
  const seed = async (from: number, to: number) => {
    await binding.batch([
      binding.prepare(`WITH RECURSIVE n(x) AS (SELECT ${from} UNION ALL SELECT x+1 FROM n WHERE x<${to})
        INSERT INTO users(id,email,name,workspace_id,google_sub,created_at,updated_at)
        SELECT 'z-owner-'||x,'owner-'||x||'@example.com','Owner '||x,'source','z-owner-'||x,'${now}','${now}' FROM n`),
      binding.prepare(`INSERT INTO shareables(id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_at,updated_at)
        SELECT id,'source',id,'File','html_page','private','project','${now}','${now}' FROM users WHERE id LIKE 'z-owner-%' AND id NOT IN (SELECT id FROM shareables)`),
      binding.prepare(
        `INSERT OR IGNORE INTO shareable_grants (shareable_id, granted_email, granted_at, granted_by) SELECT id,'viewer@example.com','${now}','viewer' FROM shareables WHERE id LIKE 'z-owner-%'`,
      ),
    ])
  }
  await seed(100, 103)
  const before = await binding
    .prepare(query.sql)
    .bind(...query.parameters)
    .all()
  expect(before.results).toHaveLength(3)
  expect(before.results.every((row) => !('fileCount' in row))).toBe(true)
  await seed(2000, 3000)
  const after = await binding
    .prepare(query.sql)
    .bind(...query.parameters)
    .all()
  expect(after.results).toEqual(before.results)
  expect(after.meta.rows_read).toBe(before.meta.rows_read)
  const fault = await binding
    .prepare(
      query.sql.replace(
        'order by "owner"."id"',
        'order by "name", "owner"."id"',
      ),
    )
    .bind(...query.parameters)
    .all()
  expect(() =>
    expect(fault.meta.rows_read).toBe(before.meta.rows_read),
  ).toThrow()
})

it('search presentation joins keep actor recency and authorized facet counts on D1', async () => {
  const { search } = await import('~/services/search/search.server')
  const actor = 'presentation-viewer'
  await binding.batch([
    binding.prepare(
      `INSERT INTO users(id,email,email_verified,name,workspace_id,google_sub,created_at,updated_at) VALUES('${actor}','presentation@example.com',1,'Presentation viewer','source','presentation-viewer-sub','${now}','${now}')`,
    ),
    binding.prepare(
      `INSERT INTO workspace_members(workspace_id,user_id,role,status,created_at,updated_at) VALUES('source','${actor}','member','active','${now}','${now}')`,
    ),
    binding.prepare(
      `INSERT INTO shareables(id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_at,updated_at,activity_at) VALUES('presentation-healthy','source','${actor}','Presentation healthy','html_page','private','project','${now}','${now}','${now}'),('presentation-denied','source','owner','Presentation denied sentinel','html_page','private','project','${now}','${now}','${now}')`,
    ),
    binding.prepare(
      `INSERT INTO shareable_viewer_recency(shareable_id,viewer_user_id,first_viewed_at,last_viewed_at) VALUES('presentation-healthy','${actor}','${now}','${now}')`,
    ),
  ])
  const result = await search(
    db,
    () => ({
      search: async () => ({
        visibilityProtocol: 2,
        items: [
          { id: 'presentation-healthy', tier: 'all', rank: 1, activityAt: now },
          { id: 'presentation-denied', tier: 'all', rank: 2, activityAt: now },
        ],
        nextCursor: null,
      }),
      groupMembers: async () => ({
        visibilityProtocol: 2,
        items: [],
        nextCursor: null,
      }),
      details: async (_input, selectedIds) =>
        selectedIds.map((id) => ({
          id,
          path: 'index.html',
          excerpt: 'Presentation excerpt',
          hasBody: true,
          matchedKeywords: ['presentation'],
        })),
    }),
    actor,
    { query: 'presentation', filters: {}, sort: 'relevance', pageSize: 20 },
    'screen',
    () => new Date(now),
  )
  expect(result).toMatchObject({
    items: [
      {
        id: 'presentation-healthy',
        lastViewedAt: now,
        updatedAt: now,
        project: { id: 'project', name: 'Project' },
      },
    ],
    facets: {
      owners: [{ id: actor, name: 'Presentation viewer', count: 1 }],
      projects: [{ id: 'project', name: 'Project', count: 1 }],
    },
  })
  expect(JSON.stringify(result)).not.toContain('Presentation denied sentinel')
  const { resolveSearchSelections } =
    await import('~/services/search/search-discovery.server')
  const labels = await resolveSearchSelections(
    db,
    actor,
    [actor, 'owner'],
    ['project'],
  )
  expect(labels.owners).toContainEqual({
    id: actor,
    name: 'Presentation viewer',
  })
  expect(labels.projects).toEqual([{ id: 'project', name: 'Project' }])
})

it('daily admission is atomic on D1 and cleanup batches use day indexes', async () => {
  const { admitSearch, pruneSearchUsage } =
    await import('~/services/search/search-quota.server')
  await db
    .insertInto('search_actor_daily_usage')
    .values({ actor_id: 'viewer', day: '2026-11-20', requests: 998 })
    .execute()
  const outcomes = await Promise.allSettled(
    Array.from({ length: 8 }, () =>
      admitSearch(db, 'viewer', '2026-11-20T23:59:59.500Z'),
    ),
  )
  expect(
    outcomes.filter((outcome) => outcome.status === 'fulfilled'),
  ).toHaveLength(2)
  for (const outcome of outcomes)
    if (outcome.status === 'rejected')
      expect(outcome.reason).toMatchObject({
        code: 'search_daily_limit_exceeded',
        retry_at: '2026-11-21T00:00:00.000Z',
      })
  await admitSearch(db, 'owner', '2026-11-20T23:59:59.500Z')
  await admitSearch(db, 'viewer', '2026-11-21T00:00:00.000Z')
  for (const table of [
    'search_actor_daily_usage',
    'search_workspace_daily_usage',
  ]) {
    const plan = await binding
      .prepare(
        `EXPLAIN QUERY PLAN SELECT rowid FROM ${table} WHERE day < ? ORDER BY day LIMIT 500`,
      )
      .bind('2026-11-21')
      .all<{ detail: string }>()
    expect(
      plan.results.some((row) => row.detail.includes(`${table}_day`)),
    ).toBe(true)
  }
  await binding
    .prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x+1 FROM n WHERE x<501)
    INSERT INTO search_workspace_daily_usage(workspace_id,day,requests) SELECT 'source', date('2020-01-01', '+' || x || ' days'),1 FROM n`)
    .run()
  expect(
    await pruneSearchUsage(
      db,
      '2026-08-01T00:00:00.000Z',
      '2026-11-21T00:00:00.000Z',
    ),
  ).toBe(500)
  expect(
    await pruneSearchUsage(
      db,
      '2026-08-01T00:00:00.000Z',
      '2026-11-21T00:00:00.000Z',
    ),
  ).toBe(1)
  expect(
    await db.selectFrom('search_actor_daily_usage').selectAll().execute(),
  ).toEqual([{ actor_id: 'viewer', day: '2026-11-21', requests: 1 }])
})

it('every search path reads shareables through an id, container or owner index search on D1', async () => {
  const { search, searchSuggestions } =
    await import('~/services/search/search.server')
  const { readSearchLogs } =
    await import('~/services/search/search-logs.server')
  const { resolveSearchSelections } =
    await import('~/services/search/search-discovery.server')
  await binding.prepare("DELETE FROM search_logs WHERE id='cutoff'").run()
  const { database, statements } = recording(binding)
  const recorded = new Kysely<DB>({
    dialect: new D1Dialect({ database }),
    plugins: [d1CompatibilityPlugin],
  })
  const index = {
    search: async () => ({
      visibilityProtocol: 2,
      items: ids.slice(0, 20).map((id, rank) => ({
        id,
        tier: 'all' as const,
        rank,
        activityAt: now,
      })),
      nextCursor: null,
    }),
    groupMembers: async () => ({
      visibilityProtocol: 2,
      items: [],
      nextCursor: null,
    }),
    details: async (_input: unknown, selected: string[]) =>
      selected.map((id) => ({ id, path: 'index.html', excerpt: '' })),
  }
  const clock = () => new Date(now)
  const query = { query: 'file', sort: 'relevance' as const, pageSize: 20 }
  await searchVisibilitySources(recorded, 'viewer', {}, now)
  await search(
    recorded,
    () => index,
    'viewer',
    { ...query, filters: {} },
    'screen',
    clock,
  )
  await search(
    recorded,
    () => index,
    'viewer',
    {
      ...query,
      filters: {
        credentialScope: {
          kind: 'agent',
          familyId: 'family',
          workspaceId: 'source',
          projectId: 'project',
          projectNameSnapshot: 'Project',
          agentProfileId: 'profile',
        },
      },
    },
    'mcp',
    clock,
  )
  await searchSuggestions(
    recorded,
    () => index,
    { id: 'viewer' },
    { ...query, filters: {} },
    now,
  )
  await searchSuggestions(
    recorded,
    () => index,
    { id: 'viewer' },
    { ...query, query: '', filters: {} },
    now,
  )
  await readSearchLogs(recorded, 'viewer', now)
  await resolveSearchSelections(
    recorded,
    'viewer',
    ['viewer', 'owner'],
    ['project'],
  )
  const bounded =
    /^SEARCH \w+ USING (?:COVERING )?INDEX (?:shareables_container_\w+ \(container_id=|sqlite_autoindex_shareables_1 \(id=|shareables_owner_(?:activity|user_id) \(owner_user_id=)/u
  const perProject = statements.filter(({ sql }) =>
    sql.includes('json_group_array'),
  )
  const plan = await unboundedShareableReads(
    binding,
    statements.filter((statement) => !perProject.includes(statement)),
    bounded,
  )
  expect(plan.reads).toBeGreaterThan(10)
  expect(plan.unbounded).toEqual([])
  const projectSources = await unboundedShareableReads(
    binding,
    perProject,
    bounded,
  )
  expect(perProject).toHaveLength(2)
  expect(
    projectSources.unbounded.filter((line) => !/^CO-ROUTINE/u.test(line)),
  ).toEqual([])
})

it('agent artifact lists read shareables through the workspace or container index on D1', async () => {
  const { listAgentReadableArtifacts } =
    await import('~/services/cli/cli-artifacts.server')
  const { database, statements } = recording(binding)
  const recorded = new Kysely<DB>({
    dialect: new D1Dialect({ database }),
    plugins: [d1CompatibilityPlugin],
  })
  const authority = {
    kind: 'agent' as const,
    familyId: 'family',
    workspaceId: 'source',
    projectId: 'project',
    projectNameSnapshot: 'Project',
    agentProfileId: 'profile',
  }
  const user = {
    id: 'viewer',
    email: 'viewer@example.test',
    emailVerified: true,
    name: null,
    image: null,
    workspaceId: 'source',
    hd: null,
    msTenantId: null,
    locale: null,
    kind: 'human' as const,
  }
  const baseUrl = 'https://app.example.test'
  await listAgentReadableArtifacts(recorded, user, authority, { baseUrl })
  await listAgentReadableArtifacts(recorded, user, authority, {
    baseUrl,
    projectId: 'project',
  })
  const plan = await unboundedShareableReads(
    binding,
    statements,
    /^SEARCH \w+ USING (?:COVERING )?INDEX (?:shareables_container_\w+ \(container_id=|sqlite_autoindex_shareables_1 \(id=|shareables_workspace_activity \(workspace_id=)/u,
  )
  expect(plan.reads).toBeGreaterThanOrEqual(2)
  expect(
    plan.unbounded.filter((line) => line !== 'MATERIALIZE artifact_page'),
  ).toEqual([])
})
