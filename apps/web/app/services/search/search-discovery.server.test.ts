import { searchVisibilitySources } from './search-visibility.server'
import {
  LOCAL_VISIBILITY_SCHEMA,
  visibilityPredicate,
} from '../search-index/visibility'
vi.mock('cloudflare:workers', () => ({ env: {} }))
import { search } from './search.server'
import type { SearchIndex } from '../search-index/query'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { facts, viewerAccessAllowed } from '~/modules/access'
import {
  buildCandidateDiscoveryQuery,
  discoverCandidates,
  discoverSuggestionCandidates,
  loadDiscoveryViewer,
  suggestionOwners,
} from './search-discovery.server'

const now = '2026-09-15T00:00:00.000Z'
let fixture: ReturnType<typeof createMigratedInMemoryDb>
const input = {
  viewerUserId: 'viewer',
  workspaceId: 'source',
  candidateIds: ['file'],
  now,
}
beforeEach(() => {
  fixture = createMigratedInMemoryDb()
  fixture.sqlite.exec(`
    INSERT INTO workspaces (id, name, plan, link_sharing_enabled, created_at) VALUES ('source','Source','team',1,'${now}'), ('external','External','free',1,'${now}');
    INSERT INTO users (id,email,email_verified,name,workspace_id,created_at,updated_at) VALUES
      ('viewer','Viewer@Example.com',1,'Viewer','source','${now}','${now}'),
      ('owner','owner@example.com',1,'Owner','source','${now}','${now}');
    INSERT INTO artifact_containers (id,workspace_id,kind,name,base_visibility,created_by_id,created_at,updated_at)
      VALUES ('project','source','project','Project','private','owner','${now}','${now}');
    INSERT INTO shareables (id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_at,updated_at,activity_at)
      VALUES ('file','source','owner','File','html_page','private','project','${now}','2026-01-01T00:00:00.000Z','${now}');
  `)
})
afterEach(async () => {
  await fixture.db.destroy()
})

const grant = `INSERT INTO shareable_grants (shareable_id, granted_email, granted_at, granted_by) VALUES ('file','VIEWER@example.com','${now}','owner');`
const defaults = `INSERT INTO project_share_defaults (id,project_container_id,email,created_at,updated_at) VALUES ('default','project','VIEWER@example.com','${now}','${now}');`
const join = `INSERT INTO project_members VALUES ('project','viewer','${now}','${now}');`
const seen = `INSERT INTO shareable_viewer_recency (shareable_id,viewer_user_id,first_viewed_at,last_viewed_at) VALUES ('file','viewer','${now}','${now}');`
const removed = `INSERT INTO workspace_members (workspace_id,user_id,role,status,created_at,updated_at) VALUES ('source','viewer','member','removed','${now}','${now}');`

test.each([
  ['private', '', false],
  ['owner', "UPDATE shareables SET owner_user_id='viewer';", true],
  [
    'removed owner',
    "UPDATE shareables SET owner_user_id='viewer';" + removed,
    false,
  ],
  ['direct mixed-case', grant, true],
  ['unverified direct', grant + 'UPDATE users SET email_verified=0;', false],
  ['removed direct', grant + removed, false],
  [
    'foreign owner',
    "UPDATE shareables SET owner_user_id='viewer'; UPDATE users SET workspace_id='external' WHERE id='viewer';",
    true,
  ],
  [
    'foreign direct',
    grant + "UPDATE users SET workspace_id='external' WHERE id='viewer';",
    true,
  ],
  ['workspace', "UPDATE shareables SET visibility='workspace';", true],
  [
    'foreign workspace',
    "UPDATE shareables SET visibility='workspace'; UPDATE users SET workspace_id='external' WHERE id='viewer';",
    false,
  ],
  [
    'removed workspace',
    "UPDATE shareables SET visibility='workspace';" + removed,
    false,
  ],
  ['member alone', "UPDATE shareables SET visibility='project';" + join, false],
  [
    'creator alone',
    "UPDATE shareables SET visibility='project'; UPDATE artifact_containers SET created_by_id='viewer';",
    true,
  ],
  [
    'creator member',
    "UPDATE shareables SET visibility='project'; UPDATE artifact_containers SET created_by_id='viewer';" +
      join,
    true,
  ],
  [
    'foreign creator member',
    "UPDATE shareables SET visibility='project'; UPDATE artifact_containers SET created_by_id='viewer'; UPDATE users SET workspace_id='external' WHERE id='viewer';" +
      join,
    false,
  ],
  [
    'removed creator member',
    "UPDATE shareables SET visibility='project'; UPDATE artifact_containers SET created_by_id='viewer';" +
      join +
      removed,
    false,
  ],
  ['default', "UPDATE shareables SET visibility='project';" + defaults, true],
  [
    'unverified default',
    "UPDATE shareables SET visibility='project'; UPDATE users SET email_verified=0;" +
      defaults,
    false,
  ],
  [
    'foreign default',
    "UPDATE shareables SET visibility='project'; UPDATE users SET workspace_id='external' WHERE id='viewer';" +
      defaults,
    true,
  ],
  [
    'base',
    "UPDATE shareables SET visibility='project'; UPDATE artifact_containers SET base_visibility='workspace';",
    true,
  ],
  [
    'removed base',
    "UPDATE shareables SET visibility='project'; UPDATE artifact_containers SET base_visibility='workspace';" +
      removed,
    false,
  ],
  [
    'removed default',
    "UPDATE shareables SET visibility='project';" + defaults + removed,
    false,
  ],
  [
    'foreign base',
    "UPDATE shareables SET visibility='project'; UPDATE artifact_containers SET base_visibility='workspace'; UPDATE users SET workspace_id='external' WHERE id='viewer';",
    false,
  ],
  ['unseen link', "UPDATE shareables SET visibility='link';", true],
  ['seen link', "UPDATE shareables SET visibility='link';" + seen, true],
  [
    'removed unseen link',
    "UPDATE shareables SET visibility='link';" + removed,
    false,
  ],
  [
    'removed seen link',
    "UPDATE shareables SET visibility='link';" + removed + seen,
    true,
  ],
  [
    'foreign unseen link',
    "UPDATE shareables SET visibility='link'; UPDATE users SET workspace_id='external' WHERE id='viewer';",
    false,
  ],
  [
    'foreign seen link',
    "UPDATE shareables SET visibility='link'; UPDATE users SET workspace_id='external' WHERE id='viewer';" +
      seen,
    true,
  ],
  [
    'foreign other viewer link',
    "UPDATE shareables SET visibility='link'; UPDATE users SET workspace_id='external' WHERE id='viewer';" +
      seen.replace("'viewer'", "'owner'"),
    false,
  ],
  [
    'suspended link',
    `UPDATE shareables SET visibility='link',link_suspended_at='${now}';` +
      seen,
    false,
  ],
  [
    'disabled link',
    "UPDATE shareables SET visibility='link'; UPDATE workspaces SET link_sharing_enabled=0;" +
      seen,
    false,
  ],
  [
    'suspended owner',
    `UPDATE shareables SET visibility='link',owner_user_id='viewer',link_suspended_at='${now}';`,
    true,
  ],
  [
    'disabled direct',
    "UPDATE shareables SET visibility='link'; UPDATE workspaces SET link_sharing_enabled=0;" +
      grant,
    true,
  ],
] as const)(
  '%s discovery and non-administrative opening',
  async (_name, setup, allowed) => {
    fixture.sqlite.exec(setup)
    const rows = await discoverCandidates(fixture.db, input)
    fixture.sqlite.exec(
      LOCAL_VISIBILITY_SCHEMA +
        `
      INSERT INTO file_policy SELECT id,owner_user_id,container_id,visibility,link_expires_at,link_suspended_at FROM shareables;
      INSERT INTO container_policy SELECT id,kind,base_visibility,created_by_id,archived_at FROM artifact_containers;
      INSERT INTO workspace_policy SELECT 1,link_sharing_enabled FROM workspaces WHERE id='source';
    `,
    )
    const sources = await searchVisibilitySources(fixture.db, 'viewer', {}, now)
    const source = sources.find((row) => row.workspaceId === 'source')
    const predicate = source && visibilityPredicate(source.visibility)
    const local = predicate
      ? fixture.sqlite
          .prepare(
            `SELECT d.shareable FROM (SELECT id AS shareable FROM shareables WHERE workspace_id='source') d WHERE (${predicate.sql})`,
          )
          .all(...predicate.bindings)
      : []
    expect(local.map((row) => row.shareable)).toEqual(allowed ? ['file'] : [])

    expect(rows).toEqual(allowed ? [{ id: 'file', workspaceId: 'source' }] : [])
    if (allowed) {
      const access = await facts(fixture.db, {
        shareableId: 'file',
        viewerUserId: 'viewer',
        now,
      })
      expect(access).not.toBeNull()
      expect(viewerAccessAllowed(access!)).toBe(true)
      expect(
        viewerAccessAllowed({
          ...access!,
          isWorkspaceAdmin: false,
          isProjectAdmin: false,
        }),
      ).toBe(true)
    }
    // The same identity matrix also crosses the orchestration boundary.
    fixture.sqlite.exec(`
      INSERT OR IGNORE INTO workspace_members(workspace_id,user_id,role,status,created_at,updated_at) VALUES('source','viewer','member','active','${now}','${now}');
      INSERT INTO workspaces(id,name,created_at) VALUES('healthy','Healthy','${now}');
      INSERT INTO artifact_containers(id,workspace_id,kind,owner_user_id,name,created_by_id,created_at,updated_at) VALUES('healthy-home','healthy','inbox','viewer','Home','viewer','${now}','${now}');
      INSERT INTO shareables(id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_at,updated_at,activity_at) VALUES('healthy','healthy','viewer','Healthy Title','html_page','private','healthy-home','${now}','${now}','${now}');
    `)
    const detailed: string[] = []
    const indexes = (workspace: string): SearchIndex => ({
      search: async () => ({
        items: [
          {
            id: workspace === 'source' ? 'file' : 'healthy',
            tier: 'all',
            rank: 1,
            activityAt: now,
          },
        ],
        visibilityProtocol: 2,
        nextCursor: null,
      }),
      groupMembers: async (request) => indexes(workspace).search(request),
      details: async (_query, ids) => {
        detailed.push(...ids)
        return ids.map((id) => ({
          id,
          path: 'index.html',
          excerpt: id === 'file' ? 'Matrix excerpt' : 'Healthy excerpt',
        }))
      },
    })
    const result = await search(
      fixture.db,
      indexes,
      'viewer',
      { query: 'alpha', filters: {}, sort: 'relevance', pageSize: 20 },
      'screen',
      () => new Date(now),
    )
    if ('error' in result) throw new Error('matrix search failed')
    expect(result.total).toEqual({ value: allowed ? 2 : 1, relation: 'eq' })
    expect(
      result.items.some(
        (row) =>
          row.title === 'Healthy Title' && row.excerpt === 'Healthy excerpt',
      ),
    ).toBe(true)
    expect(result.items.some((row) => row.id === 'file')).toBe(allowed)
    expect(detailed.includes('file')).toBe(allowed)
    if (!allowed)
      expect(JSON.stringify(result)).not.toMatch(
        /Matrix excerpt|"ownerName":"Owner"|"title":"File"/,
      )
  },
)

test.each(['owner', 'admin'] as const)(
  'an %s discovers the private project files it can open on every plan',
  async (role) => {
    fixture.sqlite.exec(`UPDATE shareables SET visibility='project';
    INSERT INTO workspace_members (workspace_id,user_id,role,status,created_at,updated_at) VALUES ('source','viewer','${role}','active','${now}','${now}');`)
    for (const plan of ['free', 'plus', 'team']) {
      fixture.sqlite.exec(
        `UPDATE workspaces SET plan='${plan}' WHERE id='source';`,
      )
      const access = await facts(fixture.db, {
        shareableId: 'file',
        viewerUserId: 'viewer',
        now,
      })
      expect(viewerAccessAllowed(access!)).toBe(true)
      expect(await discoverCandidates(fixture.db, input)).toHaveLength(1)
    }
    fixture.sqlite.exec("UPDATE workspace_members SET role='member';")
    expect(await discoverCandidates(fixture.db, input)).toEqual([])
  },
)

test.each([
  [null, true],
  ['2026-09-16T00:00:00Z', true],
  ['2026-09-15T00:00:00.123456Z', true],
  [now, false],
  ['2026-09-14T00:00:00Z', false],
  ['2026-09-16T00:00:00+00:00', false],
  ['2026-09-16T00:00:00.badZ', false],
  ['invalid', false],
])('seen link expiry %s', async (expiry, allowed) => {
  fixture.sqlite.exec("UPDATE shareables SET visibility='link';" + seen)
  await fixture.db
    .updateTable('shareables')
    .set({ link_expires_at: expiry })
    .execute()
  expect(await discoverCandidates(fixture.db, input)).toHaveLength(
    allowed ? 1 : 0,
  )
  const access = await facts(fixture.db, {
    shareableId: 'file',
    viewerUserId: 'viewer',
    now,
  })
  expect(access?.anonymousLinkAllowed).toBe(allowed)
})

test('live permission changes revoke grants, defaults, membership and seen links on the next call', async () => {
  fixture.sqlite.exec(grant)
  expect(await discoverCandidates(fixture.db, input)).toHaveLength(1)
  fixture.sqlite.exec('UPDATE users SET email_verified=0;')
  expect(await discoverCandidates(fixture.db, input)).toEqual([])
  fixture.sqlite.exec(
    "UPDATE users SET email_verified=1; DELETE FROM shareable_grants; UPDATE shareables SET visibility='project';" +
      defaults +
      join,
  )
  expect(await discoverCandidates(fixture.db, input)).toHaveLength(1)
  fixture.sqlite.exec('DELETE FROM project_share_defaults;')
  expect(await discoverCandidates(fixture.db, input)).toEqual([])
  fixture.sqlite.exec("UPDATE artifact_containers SET created_by_id='viewer';")
  expect(await discoverCandidates(fixture.db, input)).toHaveLength(1)
  fixture.sqlite.exec(
    "UPDATE users SET workspace_id='external' WHERE id='viewer';",
  )
  expect(await discoverCandidates(fixture.db, input)).toEqual([])
  fixture.sqlite.exec("UPDATE shareables SET visibility='link';" + seen)
  expect(await discoverCandidates(fixture.db, input)).toHaveLength(1)
  fixture.sqlite.exec(`UPDATE shareables SET link_suspended_at='${now}';`)
  expect(await discoverCandidates(fixture.db, input)).toEqual([])
  fixture.sqlite.exec(
    "UPDATE shareables SET link_suspended_at=NULL, visibility='private';",
  )
  expect(await discoverCandidates(fixture.db, input)).toEqual([])
})

test.each([
  'owner',
  'grant',
  'workspace',
  'default',
  'base',
  'member',
  'link',
  'none',
])('archive gate for %s', async (ground) => {
  const setups: Record<string, string> = {
    owner: "UPDATE shareables SET owner_user_id='viewer';",
    grant,
    workspace: "UPDATE shareables SET visibility='workspace';",
    default: "UPDATE shareables SET visibility='project';" + defaults,
    base: "UPDATE shareables SET visibility='project'; UPDATE artifact_containers SET base_visibility='workspace';",
    member:
      "UPDATE shareables SET visibility='project'; UPDATE artifact_containers SET created_by_id='viewer';" +
      join,
    link: "UPDATE shareables SET visibility='link';" + seen,
    none: '',
  }
  fixture.sqlite.exec(
    setups[ground] + `UPDATE artifact_containers SET archived_at='${now}';`,
  )
  expect(await discoverCandidates(fixture.db, input)).toEqual([])
  expect(
    await discoverCandidates(fixture.db, { ...input, includeArchived: true }),
  ).toHaveLength(ground === 'none' ? 0 : 1)
  if (ground !== 'none') {
    const access = await facts(fixture.db, {
      shareableId: 'file',
      viewerUserId: 'viewer',
      now,
    })
    expect(
      viewerAccessAllowed({
        ...access!,
        isWorkspaceAdmin: false,
        isProjectAdmin: false,
      }),
    ).toBe(true)
  }
})

test('owner/container filters intersect and candidate identity is not authority', async () => {
  fixture.sqlite.exec(grant)
  expect(
    await discoverCandidates(fixture.db, { ...input, ownerUserId: 'owner' }),
  ).toHaveLength(1)
  expect(
    await discoverCandidates(fixture.db, { ...input, containerId: 'project' }),
  ).toHaveLength(1)
  expect(
    await discoverCandidates(fixture.db, {
      ...input,
      ownerUserId: 'viewer',
      containerId: 'project',
    }),
  ).toEqual([])
  expect(
    await discoverCandidates(fixture.db, {
      ...input,
      ownerUserId: 'owner',
      containerId: 'missing',
    }),
  ).toEqual([])
  expect(
    await discoverCandidates(fixture.db, {
      ...input,
      candidateIds: ['file', 'file', 'missing'],
    }),
  ).toHaveLength(1)
  expect(
    await discoverCandidates(fixture.db, { ...input, candidateIds: [] }),
  ).toEqual([])
  expect(
    await discoverCandidates(fixture.db, { ...input, viewerUserId: 'missing' }),
  ).toEqual([])
})

test.each(['updated', 'viewed'] as const)(
  '%s bounds use activity or personal recency with inclusive lower and exclusive upper',
  async (field) => {
    fixture.sqlite.exec(grant)
    expect(
      await discoverCandidates(fixture.db, { ...input, date: { field } }),
    ).toHaveLength(1)
    if (field === 'viewed') {
      expect(
        await discoverCandidates(fixture.db, {
          ...input,
          date: { field, from: new Date(now) },
        }),
      ).toEqual([])
      fixture.sqlite.exec(seen)
    }
    expect(
      await discoverCandidates(fixture.db, {
        ...input,
        date: {
          field,
          from: new Date(now),
          to: new Date('2026-09-16T00:00:00.000Z'),
        },
      }),
    ).toHaveLength(1)
    expect(
      await discoverCandidates(fixture.db, {
        ...input,
        date: { field, to: new Date(now) },
      }),
    ).toEqual([])
    expect(
      await discoverCandidates(fixture.db, {
        ...input,
        date: { field, from: new Date('2026-09-16T00:00:00.000Z') },
      }),
    ).toEqual([])
  },
)

test('unseen-link fault fails the exclusion while the seen control remains discoverable', async () => {
  fixture.sqlite.exec(
    "UPDATE shareables SET visibility='link'; UPDATE users SET workspace_id='external' WHERE id='viewer';",
  )
  const query = buildCandidateDiscoveryQuery(
    fixture.db,
    'viewer',
    input,
    now,
  ).compile()
  const faultySql = query.sql.replace(
    /EXISTS \(\s*SELECT 1\s+FROM shareable_viewer_recency viewed\s+WHERE viewed.shareable_id = shareables.id\s+AND viewed.viewer_user_id = \?\s*\)/,
    '(? IS NOT NULL)',
  )
  expect(faultySql).not.toEqual(query.sql)
  const faulty = fixture.sqlite
    .prepare(faultySql)
    .all(...(query.parameters as string[]))
  expect(() => expect(faulty).toEqual([])).toThrow()
  expect(await discoverCandidates(fixture.db, input)).toEqual([])
  fixture.sqlite.exec(seen)
  expect(await discoverCandidates(fixture.db, input)).toHaveLength(1)
})

test('stopped bot and removed membership revoke identity on the next call', async () => {
  fixture.sqlite
    .exec(`INSERT INTO users (id,email,email_verified,name,workspace_id,kind,created_at,updated_at)
    VALUES ('bot','bot@example.com',1,'Bot','source','bot','${now}','${now}');
    UPDATE shareables SET owner_user_id='bot';`)
  const botInput = { ...input, viewerUserId: 'bot' }
  expect(await discoverCandidates(fixture.db, botInput)).toHaveLength(1)
  fixture.sqlite.exec(
    `UPDATE users SET bot_stopped_at='${now}' WHERE id='bot';`,
  )
  expect(await discoverCandidates(fixture.db, botInput)).toEqual([])
  fixture.sqlite.exec("UPDATE shareables SET owner_user_id='viewer';")
  expect(await discoverCandidates(fixture.db, input)).toHaveLength(1)
  fixture.sqlite.exec(removed)
  expect(await discoverCandidates(fixture.db, input)).toEqual([])
  fixture.sqlite.exec(grant)
  expect(await discoverCandidates(fixture.db, input)).toEqual([])
  fixture.sqlite.exec("DELETE FROM workspace_members WHERE user_id='viewer';")
  expect(await discoverCandidates(fixture.db, input)).toHaveLength(1)
})

test('link policy, expiry and current viewer workspace are reread between calls', async () => {
  fixture.sqlite.exec("UPDATE shareables SET visibility='link';" + seen)
  expect(await discoverCandidates(fixture.db, input)).toHaveLength(1)
  fixture.sqlite.exec('UPDATE workspaces SET link_sharing_enabled=0;')
  expect(await discoverCandidates(fixture.db, input)).toEqual([])
  fixture.sqlite.exec(
    `UPDATE workspaces SET link_sharing_enabled=1; UPDATE shareables SET link_expires_at='${now}';`,
  )
  expect(await discoverCandidates(fixture.db, input)).toEqual([])
  fixture.sqlite.exec(
    "UPDATE shareables SET link_expires_at=NULL,visibility='workspace';",
  )
  expect(await discoverCandidates(fixture.db, input)).toHaveLength(1)
  fixture.sqlite.exec(
    "UPDATE users SET workspace_id='external' WHERE id='viewer';",
  )
  expect(await discoverCandidates(fixture.db, input)).toEqual([])
})

test('mixed candidates return only qualifying IDs and omit unrelated workspace groups', async () => {
  fixture.sqlite.exec(`${grant}
    INSERT INTO workspaces (id,name,created_at) VALUES ('unrelated','Unrelated','${now}');
    INSERT INTO artifact_containers (id,workspace_id,kind,name,base_visibility,created_at,updated_at)
      VALUES ('unrelated-project','unrelated','project','Unrelated','workspace','${now}','${now}');
    INSERT INTO shareables (id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_at,updated_at)
      VALUES ('denied','source','owner','Denied','html_page','private','project','${now}','${now}'),
      ('foreign','unrelated','owner','Foreign','html_page','workspace','unrelated-project','${now}','${now}');`)
  expect(
    await discoverCandidates(fixture.db, {
      ...input,
      candidateIds: ['file', 'denied', 'foreign', 'missing'],
    }),
  ).toEqual([{ id: 'file', workspaceId: 'source' }])
  fixture.sqlite.exec(
    `UPDATE shareables SET visibility='link' WHERE id='file'; DELETE FROM shareable_grants; ${seen}`,
  )
  expect(await discoverCandidates(fixture.db, input)).toEqual([
    { id: 'file', workspaceId: 'source' },
  ])
  fixture.sqlite.exec(
    `UPDATE shareables SET link_expires_at='${now}' WHERE id='file';`,
  )
  expect(await discoverCandidates(fixture.db, input)).toEqual([])
})

test.each([
  [
    'foreign unseen link',
    "UPDATE shareables SET visibility='link'; UPDATE users SET workspace_id='external' WHERE id='viewer';",
  ],
  [
    'archived owner',
    `UPDATE shareables SET owner_user_id='viewer'; UPDATE artifact_containers SET archived_at='${now}';`,
  ],
])('%s can open but is not discoverable', async (_name, setup) => {
  fixture.sqlite.exec(setup)
  const access = await facts(fixture.db, {
    shareableId: 'file',
    viewerUserId: 'viewer',
    now,
  })
  expect(viewerAccessAllowed(access!)).toBe(true)
  expect(await discoverCandidates(fixture.db, input)).toEqual([])
})

test.each(['updated', 'viewed'] as const)(
  '%s bounds preserve milliseconds and normalize stored UTC precision in both paths',
  async (field) => {
    fixture.sqlite.exec(grant + seen)
    for (const stored of [
      now,
      '2026-09-15T00:00:00Z',
      '2026-09-15T00:00:00.001Z',
    ]) {
      fixture.sqlite
        .prepare('UPDATE shareables SET activity_at = ?')
        .run(stored)
      fixture.sqlite
        .prepare('UPDATE shareable_viewer_recency SET last_viewed_at = ?')
        .run(stored)
      for (const bound of [now, '2026-09-15T00:00:00.001Z']) {
        for (const edge of ['from', 'to'] as const) {
          const allowed =
            edge === 'from'
              ? new Date(stored).getTime() >= new Date(bound).getTime()
              : new Date(stored).getTime() < new Date(bound).getTime()
          const filtered = {
            ...input,
            date: { field, [edge]: new Date(bound) },
          }
          const context = `${stored} ${edge} ${bound}`
          expect(
            await discoverCandidates(fixture.db, filtered),
            context,
          ).toEqual(allowed ? [{ id: 'file', workspaceId: 'source' }] : [])
        }
      }
    }
  },
)

test('plural owners and Home intersect archive and personal viewed filters', async () => {
  fixture.sqlite.exec(`
    UPDATE shareables SET owner_user_id='viewer';
    UPDATE artifact_containers SET archived_at='${now}' WHERE id='project';
    INSERT INTO artifact_containers(id,workspace_id,kind,owner_user_id,name,created_by_id,created_at,updated_at) VALUES('inbox','source','inbox','viewer','Home','viewer','${now}','${now}');
    INSERT INTO shareables(id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_at,updated_at,activity_at) VALUES('home-file','source','viewer','Home File','html_page','private','inbox','${now}','${now}','${now}');
    INSERT INTO shareable_viewer_recency(shareable_id,viewer_user_id,first_viewed_at,last_viewed_at) VALUES('home-file','viewer','${now}','${now}');
  `)
  const selection = {
    ...input,
    candidateIds: ['file', 'home-file'],
    ownerUserIds: ['viewer', 'owner'],
  }
  expect(
    await discoverCandidates(fixture.db, {
      ...selection,
      location: { kind: 'home' },
      date: { field: 'viewed', from: new Date(now) },
    }),
  ).toEqual([{ id: 'home-file', workspaceId: 'source' }])
  expect(
    await discoverCandidates(fixture.db, {
      ...selection,
      location: { kind: 'project', id: 'project' },
    }),
  ).toEqual([])
  expect(
    await discoverCandidates(fixture.db, {
      ...selection,
      location: { kind: 'project', id: 'project' },
      includeArchived: true,
    }),
  ).toEqual([{ id: 'file', workspaceId: 'source' }])
  expect(
    await discoverCandidates(fixture.db, {
      ...selection,
      location: { kind: 'home' },
      ownerUserIds: ['owner'],
    }),
  ).toEqual([])
})

test('typeahead checks live eligibility and filters for ranked owned, viewed and shared candidates', async () => {
  fixture.sqlite.exec(`
    UPDATE shareables SET visibility='link';
    ${seen}
    INSERT INTO shareables (id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_at,updated_at,activity_at)
      VALUES ('owned','source','viewer','Owned','html_page','private','project','${now}','${now}','${now}'),
             ('denied','source','owner','Denied','html_page','private','project','${now}','${now}','${now}');
    INSERT INTO project_share_defaults (id,project_container_id,email,created_at,updated_at)
      VALUES ('suggest-default','project','viewer@example.com','${now}','${now}');
  `)
  const domain = await discoverSuggestionCandidates(fixture.db, {
    workspaceId: 'source',
    candidateIds: ['file', 'owned', 'denied'],
    viewerUserId: 'viewer',
    now,
  })
  expect(domain).toEqual([
    { workspaceId: 'source', id: 'file' },
    { workspaceId: 'source', id: 'owned' },
  ])
  expect(
    await discoverSuggestionCandidates(fixture.db, {
      workspaceId: 'source',
      candidateIds: ['file', 'owned', 'denied'],
      viewerUserId: 'viewer',
      now,
      ownerUserIds: ['viewer'],
    }),
  ).toEqual([{ workspaceId: 'source', id: 'owned' }])
  fixture.sqlite.exec(
    "UPDATE shareables SET link_suspended_at='2026-09-01' WHERE id='file'",
  )
  expect(
    await discoverSuggestionCandidates(fixture.db, {
      workspaceId: 'source',
      candidateIds: ['file', 'owned', 'denied'],
      viewerUserId: 'viewer',
      now,
    }),
  ).toEqual([{ workspaceId: 'source', id: 'owned' }])
})

test('owner suggestions require currently discoverable files and omit counts', async () => {
  fixture.sqlite.exec(
    grant +
      `
    INSERT INTO shareables (id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_at,updated_at,activity_at)
      VALUES ('denied','source','owner','Denied count sentinel','html_page','private','project','${now}','${now}','${now}');
  `,
  )
  const read = () => suggestionOwners(fixture.db, input, 'Owner')
  const healthy = await read()
  expect(healthy).toEqual([{ id: 'owner', name: 'Owner' }])
  expect(JSON.stringify(healthy)).not.toContain('Denied count sentinel')
  fixture.sqlite.exec("DELETE FROM shareable_grants WHERE shareable_id='file'")
  expect(await read()).toEqual([])
})

test('candidate authority reads the current email with the same normalization as opening', async () => {
  fixture.sqlite.exec(
    grant +
      `
    INSERT INTO shareables(id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_at,updated_at,activity_at)
    VALUES('healthy','source','owner','Healthy','html_page','private','project','${now}','${now}','${now}'),
      ('accented','source','owner','Accented','html_page','private','project','${now}','${now}','${now}');
    INSERT INTO shareable_grants (shareable_id, granted_email, granted_at, granted_by) VALUES('healthy','renamed@example.test','${now}','owner'),('accented','ö@example.test','${now}','owner');
  `,
  )
  const viewer = await loadDiscoveryViewer(fixture.db, 'viewer')
  const candidates = {
    ...input,
    viewer,
    candidateIds: ['file', 'healthy', 'accented'],
  }
  fixture.sqlite.exec(
    "UPDATE users SET email='Renamed@Example.test' WHERE id='viewer'",
  )
  expect(await discoverCandidates(fixture.db, candidates)).toEqual([
    { id: 'healthy', workspaceId: 'source' },
  ])
  fixture.sqlite.exec(
    "UPDATE users SET email='Ö@example.test' WHERE id='viewer'",
  )
  const accented = await facts(fixture.db, {
    shareableId: 'accented',
    viewerUserId: 'viewer',
    now,
  })
  expect(accented?.hasShareableGrant).toBe(false)
  expect(await discoverCandidates(fixture.db, candidates)).toEqual([])
  fixture.sqlite.exec(
    "UPDATE users SET email='Renamed@Example.test', email_verified=0 WHERE id='viewer'",
  )
  expect(await discoverCandidates(fixture.db, candidates)).toEqual([])
})

test('historical ownership routes through keyed counts without enumerating 100,000 revoked files', async () => {
  fixture.sqlite.exec(
    `
    WITH RECURSIVE n(x) AS (SELECT 0 UNION ALL SELECT x+1 FROM n WHERE x<99999)
    INSERT INTO shareables(id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_at,updated_at)
    SELECT 'owned-'||x,'source','viewer','Owned','html_page','private','project','${now}','${now}' FROM n;
  ` +
      removed +
      grant,
  )
  let returnedRows = 0
  const counted = fixture.db.withPlugin({
    transformQuery: ({ node }) => node,
    transformResult: ({ result }) => {
      returnedRows += result.rows.length
      return Promise.resolve(result)
    },
  })
  const sources = await searchVisibilitySources(counted, 'viewer', {}, now)
  expect(sources).toMatchObject([
    {
      workspaceId: 'source',
      visibility: { identity: false, grants: [] },
    },
  ])
  expect(returnedRows).toBeLessThanOrEqual(5)
  expect(JSON.stringify(sources)).not.toContain('owned-')
  expect(
    fixture.sqlite
      .prepare(
        "SELECT file_count FROM search_owner_workspaces WHERE actor_id='viewer' AND workspace_id='source'",
      )
      .get(),
  ).toEqual({ file_count: 100_000 })
}, 15_000)
