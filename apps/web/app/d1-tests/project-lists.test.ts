import { fileURLToPath } from 'node:url'
import { createTestHarness } from 'wrangler'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({
  env: { ['BETTER_AUTH_' + 'SECRET']: 'd1-test-secret-with-enough-entropy' },
}))

import type { SessionUser } from '../lib/user'
import { createDb } from '../services/db.server'
import { projectFileRowsQuery } from '../routes/_protected/+lib/project-subpage.server'
import { listCliArtifacts } from '../services/cli-artifacts.server'
import {
  listFeedEvents,
  listProjectViewRanking,
} from '../services/events.server'
import {
  listJoinedProjectsForDropdown,
  listProjectsForIndex,
} from '../services/project-membership.server'
import { listProjectPins } from '../services/project-pins.server'
import {
  findProjectPage,
  listSharedProjects,
  listWorkspaceProjects,
} from '../services/projects.server'

const server = createTestHarness({
  root: fileURLToPath(new URL('../..', import.meta.url)),
  workers: [{ configPath: './wrangler.sandbox.jsonc' }],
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
const member = sessionUser('pl-member', 'member@a.example.test', 'pl-a')
const outsider = sessionUser('pl-outsider', 'outsider@b.example.test', 'pl-b')

const FILES = [
  ['pl00000001', 'project', 'pl-host'],
  ['pl00000002', 'workspace', 'pl-host'],
  ['pl00000003', 'private', 'pl-host'],
  ['pl00000004', 'link', 'pl-host'],
  ['pl00000005', 'private', 'pl-outsider'],
  ['pl00000006', 'private', 'pl-host'],
] as const
const OPENS: Record<string, string[]> = {
  [member.id]: ['pl00000001', 'pl00000002', 'pl00000004'],
  [outsider.id]: ['pl00000001', 'pl00000005', 'pl00000006'],
}

beforeAll(async () => {
  await server.listen()
  await worker.applyD1Migrations('DB')
  database = (await worker.getEnv()).DB
  await database.batch([
    database.prepare(
      `INSERT INTO workspaces (id, name, plan, link_sharing_enabled, created_at)
       VALUES ('pl-a', 'A', 'team', 1, '${at}'), ('pl-b', 'B', 'free', 1, '${at}')`,
    ),
    database.prepare(
      `INSERT INTO users (id, email, email_verified, name, workspace_id, google_sub, created_at, updated_at)
       VALUES ('pl-host', 'host@a.example.test', 1, 'Host', 'pl-a', 'pl-host', '${at}', '${at}'),
              ('pl-member', 'member@a.example.test', 1, 'Member', 'pl-a', 'pl-member', '${at}', '${at}'),
              ('pl-outsider', 'outsider@b.example.test', 1, 'Outsider', 'pl-b', 'pl-outsider', '${at}', '${at}')`,
    ),
    database.prepare(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
       VALUES ('pl-a', 'pl-host', 'owner', 'active', '${at}', '${at}'),
              ('pl-a', 'pl-member', 'member', 'active', '${at}', '${at}')`,
    ),
    database.prepare(
      `INSERT INTO artifact_containers (id, workspace_id, kind, name, base_visibility, created_by_id, created_at, updated_at)
       VALUES ('pl-project', 'pl-a', 'project', 'Project', 'workspace', 'pl-host', '${at}', '${at}'),
              ('pl-filler', 'pl-a', 'project', 'Filler', 'workspace', 'pl-host', '${at}', '${at}')`,
    ),
    database.prepare(
      `INSERT INTO project_share_defaults (id, project_container_id, email, role, created_by_id, created_at, updated_at)
       VALUES ('pl-audience', 'pl-project', 'OUTSIDER@b.example.test', 'viewer', 'pl-host', '${at}', '${at}')`,
    ),
    database.prepare(
      `INSERT INTO project_members (container_id, user_id, joined_at, last_seen_at)
       VALUES ('pl-project', 'pl-member', '${at}', '2000-01-01T00:00:00.000Z'),
              ('pl-project', 'pl-outsider', '${at}', '2000-01-01T00:00:00.000Z')`,
    ),
    ...FILES.map(([id, visibility, owner]) =>
      database
        .prepare(
          `INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, container_id, created_at, updated_at, activity_at)
           VALUES (?, 'pl-a', ?, ?, 'html_page', ?, 'pl-project', ?, ?, ?)`,
        )
        .bind(id, owner, id, visibility, now, now, now),
    ),
    database.prepare(`WITH RECURSIVE n(x) AS (SELECT 1 UNION ALL SELECT x + 1 FROM n WHERE x < 500)
      INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, container_id, created_at, updated_at, activity_at)
      SELECT printf('pf%08d', x), 'pl-a', 'pl-host', 'Filler', 'html_page', 'workspace', 'pl-filler', '${now}', '${now}', '${now}' FROM n`),
    database.prepare(
      `INSERT INTO shareable_grants (shareable_id, granted_email, granted_by, granted_at)
       VALUES ('pl00000006', 'outsider@b.example.test', 'pl-host', '${at}')`,
    ),
    database.prepare(
      `INSERT INTO project_pins (container_id, shareable_id, created_at)
       SELECT 'pl-project', id, '${at}' FROM shareables WHERE container_id = 'pl-project'`,
    ),
    database.prepare(
      `INSERT INTO events (id, workspace_id, type, shareable_id, actor_user_id, subject_id, created_at)
       SELECT 'viewed-' || id, 'pl-a', 'artifact_viewed', id, NULL, NULL, '${now}' FROM shareables WHERE container_id = 'pl-project'
       UNION ALL
       SELECT 'created-' || id, 'pl-a', 'artifact_created', id, owner_user_id, 'created-' || id, '${now}' FROM shareables WHERE container_id = 'pl-project'`,
    ),
  ])
})

afterAll(async () => {
  await server.close()
})

function recording(source: D1Database) {
  const statements: { sql: string; params: unknown[] }[] = []
  const proxy = new Proxy(source, {
    get(target, property) {
      if (property === 'prepare')
        return (sql: string) => {
          const statement = target.prepare(sql)
          return new Proxy(statement, {
            get(inner, key) {
              if (key === 'bind')
                return (...params: unknown[]) => {
                  statements.push({ sql, params })
                  return inner.bind(...params)
                }
              const value = Reflect.get(inner, key)
              return typeof value === 'function' ? value.bind(inner) : value
            },
          })
        }
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { database: proxy, statements }
}

async function projectLists(user: SessionUser) {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(now))
  const { database: recorded, statements } = recording(database)
  const db = createDb(recorded)
  const page = await findProjectPage(db, user, 'pl-project')
  if (!page) throw new Error(`${user.id} cannot open the project page`)
  const sorted = (ids: string[]) => [...new Set(ids)].sort()
  const files = sorted(
    (await projectFileRowsQuery(db, page.access, user).execute()).map(
      (row) => row.id,
    ),
  )
  const pins = sorted(
    (await listProjectPins(db, page.access, now)).map((row) => row.shareableId),
  )
  const activity = sorted(
    (
      await listFeedEvents(db, {
        user,
        slice: 'project',
        project: page.access,
        timeZone: 'UTC',
        targetRows: 50,
        maxRawEvents: 100,
      })
    ).rows
      .filter((row) => row.type === 'artifact_created')
      .map((row) => row.shareableId),
  )
  const ranking = sorted(
    (await listProjectViewRanking(db, { project: page.access, now })).map(
      (row) => row.shareableId,
    ),
  )
  const cli = await listCliArtifacts(db, user, {
    baseUrl: 'https://example.com',
    projectId: 'pl-project',
  })
  const index = (await listProjectsForIndex(db, user, now)).find(
    (row) => row.id === 'pl-project',
  )
  const dropdown = (await listJoinedProjectsForDropdown(db, user, 10)).find(
    (row) => row.id === 'pl-project',
  )
  const summary =
    page.kind === 'member'
      ? (await listWorkspaceProjects(db, user.workspaceId, user)).find(
          (row) => row.id === 'pl-project',
        )
      : (await listSharedProjects(db, user)).find(
          (row) => row.id === 'pl-project',
        )
  vi.useRealTimers()
  return {
    lists: {
      kind: page.kind,
      files,
      pins,
      activity,
      ranking,
      cli: cli.kind === 'ok' ? sorted(cli.data.artifacts.map((a) => a.id)) : [],
      counts: [index?.fileCount, dropdown?.fileCount, summary?.fileCount],
      newCounts: [index?.newCount, dropdown?.newCount],
    },
    statements,
  }
}

async function unboundedShareableReads(
  statements: { sql: string; params: unknown[] }[],
) {
  const lines: string[] = []
  const reads: string[] = []
  for (const { sql, params } of statements) {
    if (!/\bshareables\b/u.test(sql) || !/^\s*(?:select|with)\b/iu.test(sql))
      continue
    const names = new Set(['shareables'])
    for (const [, alias] of sql.matchAll(
      /\bshareables"?\s+(?:as\s+)?"?(\w+)"?/giu,
    ))
      if (
        !/^(?:where|on|join|inner|left|cross|order|group|limit|union|set)$/iu.test(
          alias,
        )
      )
        names.add(alias)
    const { results } = await database
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(...params)
      .all<{ detail: string }>()
    const details = results.map((row) => row.detail)
    lines.push(...details)
    reads.push(
      ...details.filter((line) => {
        const table = /^(?:SCAN|SEARCH) (\w+)\b/u.exec(line)?.[1]
        return table !== undefined && names.has(table)
      }),
    )
  }
  return {
    reads: reads.length,
    unbounded: [
      ...reads.filter(
        (line) =>
          !/^SEARCH \w+ USING (?:COVERING )?INDEX (?:shareables_container_\w+ \(container_id=|sqlite_autoindex_shareables_1 \(id=)/u.test(
            line,
          ),
      ),
      ...lines.filter((line) => /MATERIALIZE|CO-ROUTINE/u.test(line)),
    ],
  }
}

describe('project lists on D1', () => {
  it.each([
    ['member', member],
    ['outside audience member', outsider],
  ] as const)(
    'every project list shows the %s exactly the files they can open, reading shareables by container or id',
    async (_, user) => {
      const { lists, statements } = await projectLists(user)
      const opens = OPENS[user.id]
      const owned: string[] = FILES.filter(
        ([, , owner]) => owner === user.id,
      ).map(([id]) => id)
      expect(lists).toEqual({
        kind: user === member ? 'member' : 'shared',
        files: opens,
        pins: opens,
        activity: opens,
        ranking: opens,
        cli: opens,
        counts: [opens.length, opens.length, opens.length],
        newCounts: [
          opens.filter((id) => !owned.includes(id)).length,
          opens.filter((id) => !owned.includes(id)).length,
        ],
      })

      const plan = await unboundedShareableReads(statements)
      expect(plan.reads).toBeGreaterThan(0)
      expect(plan.unbounded).toEqual([])
    },
  )

  it('flags a read of shareables that no container or id bounds', async () => {
    const kysely = createDb(database)
      .selectFrom('shareables as s')
      .select('s.id')
      .where('s.visibility', '=', 'link')
      .compile()
    const plan = await unboundedShareableReads([
      {
        sql: 'SELECT id FROM shareables WHERE visibility = ?',
        params: ['link'],
      },
      {
        sql: 'SELECT p.shareable_id FROM project_pins p JOIN (SELECT * FROM shareables ORDER BY id LIMIT 10) s ON s.id = p.shareable_id',
        params: [],
      },
      {
        sql: 'SELECT s.id FROM shareables AS s WHERE s.visibility = ?',
        params: ['link'],
      },
      {
        sql: 'WITH picked AS (SELECT id FROM shareables WHERE visibility = ?) SELECT id FROM picked',
        params: ['link'],
      },
      { sql: kysely.sql, params: [...kysely.parameters] },
    ])
    expect(plan.unbounded).toEqual([
      expect.stringMatching(/^SCAN shareables\b/u),
      expect.stringMatching(/^SCAN shareables\b/u),
      expect.stringMatching(/^SCAN s\b/u),
      expect.stringMatching(/^SCAN shareables\b/u),
      expect.stringMatching(/^SCAN s\b/u),
      expect.stringMatching(/^(?:MATERIALIZE|CO-ROUTINE)/u),
    ])
  })
})
