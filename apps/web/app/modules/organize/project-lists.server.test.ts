import { expect, test, vi } from 'vitest'

vi.mock('cloudflare:workers', () => ({ env: {} }))
vi.mock(
  '~/services/artifact/artifact-readback.server',
  async (importOriginal) => ({
    ...(await importOriginal<object>()),
    shareUrl: () => '',
  }),
)

import { sql, type Kysely } from 'kysely'
import type { SessionUser } from '~/lib/user'
import { canOpenSql, workspaceAccessRevokedSql } from '~/modules/access'
import { loadProjectSubpageContext } from '~/routes/_protected/+lib/project-subpage.server'
import { projectFileRowsQuery } from '~/routes/_protected/+lib/project-subpage.server'
import {
  describeCase,
  NOW,
  seedAccessMatrix,
  seedSkillTwins,
} from '~/test/access-matrix-fixture'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'
import { listCliArtifacts } from '~/services/cli/cli-artifacts.server'
import {
  listFeedEvents,
  listProjectViewRanking,
} from '~/services/events.server'
import {
  listJoinedProjectsForDropdown,
  listProjectsForIndex,
} from './project-membership.server'
import { listProjectPins } from './project-pins.server'
import {
  findProjectPage,
  listSharedProjects,
  listWorkspaceProjects,
} from './projects.server'

const VIEWER_SAMPLE = [1, 2, 3, 8, 14, 16, 21, 28].map((index) => `v${index}.1`)

type Db = Kysely<DB>
type Counts = (db: Db, user: SessionUser) => Promise<Map<string, number>>

const FILE_COUNTS: Record<string, Counts> = {
  'projects index': async (db, user) =>
    new Map(
      (await listProjectsForIndex(db, user, NOW)).map((r) => [
        r.id,
        r.fileCount,
      ]),
    ),
  'joined dropdown': async (db, user) =>
    new Map(
      (await listJoinedProjectsForDropdown(db, user, 1000)).map((r) => [
        r.id,
        r.fileCount,
      ]),
    ),
  'workspace projects': async (db, user) =>
    new Map(
      (await listWorkspaceProjects(db, user.workspaceId, user)).map((r) => [
        r.id,
        r.fileCount,
      ]),
    ),
  'shared projects': async (db, user) =>
    new Map(
      (await listSharedProjects(db, user)).map((r) => [r.id, r.fileCount]),
    ),
}

const NEW_COUNTS: Record<string, Counts> = {
  'projects index': async (db, user) =>
    new Map(
      (await listProjectsForIndex(db, user, NOW)).map((r) => [
        r.id,
        r.newCount,
      ]),
    ),
  'joined dropdown': async (db, user) =>
    new Map(
      (await listJoinedProjectsForDropdown(db, user, 1000)).map((r) => [
        r.id,
        r.newCount,
      ]),
    ),
}

async function subpage(db: Db, user: SessionUser, projectId: string) {
  try {
    return (await loadProjectSubpageContext(db, user, projectId)).project
  } catch (error) {
    if (error instanceof Response && error.status === 404) return null
    throw error
  }
}

const PROJECT_LISTS: Record<
  string,
  (db: Db, user: SessionUser, projectId: string) => Promise<string[] | null>
> = {
  'project page files': async (db, user, projectId) => {
    const page = await findProjectPage(db, user, projectId)
    if (!page) return null
    const rows = await projectFileRowsQuery(db, page.access, user).execute()
    return rows.map((row) => row.id)
  },
  'project pins': async (db, user, projectId) => {
    const project = await subpage(db, user, projectId)
    if (!project) return null
    const rows = await listProjectPins(db, project, NOW)
    return rows.map((row) => row.shareableId)
  },
  'project activity': async (db, user, projectId) => {
    const project = await subpage(db, user, projectId)
    if (!project) return null
    const result = await listFeedEvents(db, {
      user,
      slice: 'project',
      project,
      timeZone: 'UTC',
      targetRows: 1000,
      maxRawEvents: 5000,
    })
    return result.rows
      .filter((row) => row.type === 'artifact_created')
      .map((row) => row.shareableId)
  },
  'CLI project list': async (db, user, projectId) => {
    const ids: string[] = []
    let cursor: string | undefined
    for (;;) {
      const result = await listCliArtifacts(db, user, {
        baseUrl: 'https://example.com',
        projectId,
        cursor,
      })
      if (result.kind !== 'ok') return null
      ids.push(...result.data.artifacts.map((artifact) => artifact.id))
      if (!result.data.next_cursor) return ids
      cursor = result.data.next_cursor
    }
  },
}

function seedProjectActivity(
  sqlite: ReturnType<typeof createMigratedInMemoryDb>['sqlite'],
) {
  sqlite.exec(`
    INSERT INTO project_pins (container_id, shareable_id, created_at)
      SELECT s.container_id, s.id, '${NOW}' FROM shareables s
      JOIN artifact_containers c ON c.id = s.container_id
      WHERE c.kind = 'project';
    INSERT INTO activities (id, workspace_id, type, shareable_id, actor_user_id, subject_id, created_at)
      SELECT 'viewed:' || id, workspace_id, 'artifact_viewed', id, NULL, NULL, '${NOW}'
      FROM shareables;
    INSERT INTO activities (id, workspace_id, type, shareable_id, actor_user_id, subject_id, created_at)
      SELECT 'created:' || id, workspace_id, 'artifact_created', id, owner_user_id, 'created:' || id, '${NOW}'
      FROM shareables;
    INSERT OR IGNORE INTO project_members (container_id, user_id, joined_at, last_seen_at)
      SELECT c.id, substr(c.id, 1, instr(c.id, '/') - 1), '${NOW}', '${NOW}'
      FROM artifact_containers c WHERE c.kind = 'project';
    UPDATE project_members SET last_seen_at = '2000-01-01T00:00:00.000Z';
  `)
}

test('every project list and count shows the files canOpenSql opens in that project, never a skill, except link files an outsider or a revoked member only holds the link to', async () => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(new Date(NOW))
  const { db, sqlite } = createMigratedInMemoryDb()
  seedAccessMatrix(sqlite, {
    artifactsInContainerWorkspace: true,
    viewerIds: VIEWER_SAMPLE,
  })
  seedSkillTwins(sqlite)
  seedProjectActivity(sqlite)

  const mismatches: string[] = []
  const checked = new Map<string, number>()
  const record = (list: string, ok: boolean, detail: () => string) => {
    checked.set(list, (checked.get(list) ?? 0) + 1)
    if (!ok) mismatches.push(`${list}: ${detail()}`)
  }
  for (const id of VIEWER_SAMPLE) {
    const row = await db
      .selectFrom('users')
      .selectAll()
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    const user: SessionUser = {
      id,
      email: row.email,
      emailVerified: row.email_verified === 1,
      name: row.name,
      image: null,
      workspaceId: row.workspace_id,
      hd: null,
      msTenantId: null,
      locale: null,
      kind: row.kind === 'bot' ? 'bot' : 'human',
    }
    const opens = new Map<string, string[]>()
    for (const file of await db
      .selectFrom('shareables')
      .innerJoin(
        'artifact_containers',
        'artifact_containers.id',
        'shareables.container_id',
      )
      .select(['shareables.id', 'artifact_containers.id as container_id'])
      .where('artifact_containers.kind', '=', 'project')
      .where('shareables.artifact_kind', '!=', 'skill')
      .where('shareables.id', '>', `${id}/`)
      .where('shareables.id', '<', `${id}0`)
      .where(canOpenSql({ viewerUserId: id, now: NOW }))
      .where(
        sql<boolean>`(
          shareables.visibility <> 'link'
          OR (
            (
              shareables.workspace_id = ${row.workspace_id}
              OR shareables.owner_user_id = ${id}
            )
            AND NOT ${workspaceAccessRevokedSql(sql.ref('shareables.workspace_id'), sql`${id}`)}
          )
          OR (
            ${row.email_verified} = 1
            AND EXISTS (
              SELECT 1 FROM shareable_grants g
              WHERE g.shareable_id = shareables.id
                AND lower(g.granted_email) = lower(${row.email})
            )
          )
        )`,
      )
      .execute())
      opens.set(file.container_id, [
        ...(opens.get(file.container_id) ?? []),
        file.id,
      ])
    const projects = await db
      .selectFrom('artifact_containers')
      .select('id')
      .where('kind', '=', 'project')
      .where('id', '>', `${id}/`)
      .where('id', '<', `${id}0`)
      .execute()

    for (const [list, counts] of Object.entries(FILE_COUNTS))
      for (const [projectId, count] of await counts(db, user)) {
        const want = opens.get(projectId)?.length ?? 0
        record(list, count === want, () => `${projectId} ${count} != ${want}`)
      }
    for (const [list, counts] of Object.entries(NEW_COUNTS))
      for (const [projectId, count] of await counts(db, user)) {
        const want = (opens.get(projectId) ?? []).filter(
          (file) => !describeCase(file).includes(' owner '),
        ).length
        record(
          `${list} new`,
          count === want,
          () => `${projectId} ${count} != ${want}`,
        )
      }
    for (const { id: projectId } of projects) {
      const want = (opens.get(projectId) ?? []).toSorted()
      for (const [list, read] of Object.entries(PROJECT_LISTS)) {
        const got = await read(db, user, projectId)
        if (got === null) continue
        const sorted = got.toSorted()
        record(
          list,
          sorted.join() === want.join(),
          () =>
            `${describeCase(sorted.find((file) => !want.includes(file)) ?? want.find((file) => !sorted.includes(file))!)}`,
        )
      }
      const project = await subpage(db, user, projectId)
      if (project) {
        const ranking = await listProjectViewRanking(db, { project, now: NOW })
        record(
          'view ranking',
          ranking.every((r) => want.includes(r.shareableId)) &&
            ranking.length === Math.min(5, want.length),
          () => `${projectId} ${ranking.length} rows`,
        )
      }
    }
  }

  expect(mismatches.slice(0, 20)).toEqual([])
  expect(
    Object.fromEntries([...checked].map(([list, count]) => [list, count > 0])),
  ).toEqual(
    Object.fromEntries(
      [
        ...Object.keys(FILE_COUNTS),
        ...Object.keys(NEW_COUNTS).map((list) => `${list} new`),
        ...Object.keys(PROJECT_LISTS),
        'view ranking',
      ].map((list) => [list, true]),
    ),
  )
  vi.useRealTimers()
  await db.destroy()
}, 120_000)
