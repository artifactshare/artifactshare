import { sql, type Kysely, type RawBuilder } from 'kysely'
import {
  projectAccessAllowedSql,
  projectInReachSql,
  projectActionAllowedSql,
  visibleFiles,
} from '~/modules/access'
import { nowIso } from '~/lib/datetime'
import { externalAudienceSql } from './project-share-defaults.server'
import type { SessionUser } from '~/lib/user'
import type { DB } from '~/types/db'

type Db = Kysely<DB>
export type MembershipResult = 'joined' | 'left' | 'not-found' | 'forbidden'

async function accessibleProject(db: Db, id: string, user: SessionUser) {
  return await db
    .selectFrom('artifact_containers as c')
    .select(['c.id', 'c.workspace_id', 'c.base_visibility'])
    .where('c.id', '=', id)
    .where('c.kind', '=', 'project')
    .where('c.archived_at', 'is', null)
    .where(projectActionAllowedSql('c', user, 'project.view'))
    .executeTakeFirst()
}

export async function joinProject(
  db: Db,
  { containerId, user }: { containerId: string; user: SessionUser },
): Promise<MembershipResult> {
  const project = await accessibleProject(db, containerId, user)
  if (!project) return 'not-found'
  const now = new Date().toISOString()
  await db
    .insertInto('project_members')
    .values({
      container_id: containerId,
      user_id: user.id,
      joined_at: now,
      last_seen_at: now,
    })
    .onConflict((oc) => oc.doNothing())
    .execute()
  return 'joined'
}
export async function leaveProject(
  db: Db,
  { containerId, user }: { containerId: string; user: SessionUser },
): Promise<MembershipResult> {
  const project = await accessibleProject(db, containerId, user)
  if (!project) return 'not-found'
  await db
    .deleteFrom('project_members')
    .where('container_id', '=', containerId)
    .where('user_id', '=', user.id)
    .execute()
  return 'left'
}
export async function touchProjectSeen(
  db: Db,
  { containerId, userId }: { containerId: string; userId: string },
) {
  return await db
    .updateTable('project_members')
    .set({ last_seen_at: new Date().toISOString() })
    .where('container_id', '=', containerId)
    .where('user_id', '=', userId)
    .execute()
}

function projectFileCounts(
  db: Db,
  viewerUserId: string,
  lastSeenAt: RawBuilder<string | null>,
  now: string,
) {
  const files = visibleFiles(
    db,
    { kind: 'listedProject', viewerUserId, container: 'c.id' },
    now,
  )
  return [
    files.select(sql<number>`count(*)`.as('count')).as('fileCount'),
    files
      .select(sql<number>`count(*)`.as('count'))
      .where(
        sql<boolean>`coalesce((select pa.arrived_at from project_arrivals pa where pa.container_id = shareables.container_id and pa.shareable_id = shareables.id), shareables.created_at) > ${lastSeenAt}`,
      )
      .where('shareables.owner_user_id', '<>', viewerUserId)
      .as('newCount'),
  ] as const
}

export async function listProjectsForIndex(
  db: Db,
  user: SessionUser,
  now = nowIso(),
) {
  const rows = await db
    .selectFrom('artifact_containers as c')
    .leftJoin('users as access_viewer', (join) =>
      join.on(sql<boolean>`${sql.ref('access_viewer.id')} = ${user.id}`),
    )
    .select([
      'c.id',
      'c.name',
      'c.description',
      'c.base_visibility as baseVisibility',
      'c.updated_at as updatedAt',
      'c.archived_at as archivedAt',
      'c.workspace_id as workspaceId',
      ...projectFileCounts(
        db,
        user.id,
        sql`(select pm.last_seen_at from project_members pm where pm.container_id=c.id and pm.user_id=${user.id})`,
        now,
      ),
      sql<number>`exists(select 1 from project_share_defaults d where d.project_container_id=c.id and ${externalAudienceSql(sql.ref('d.email'), sql.ref('c.workspace_id'))})`.as(
        'hasExternal',
      ),
      sql<number>`exists(select 1 from project_members pm where pm.container_id=c.id and pm.user_id=access_viewer.id)`.as(
        'joined',
      ),
    ])
    .where('c.kind', '=', 'project')
    .where(projectInReachSql('c', user.id))
    .where(projectAccessAllowedSql('c', 'access_viewer'))
    .orderBy('c.updated_at', 'desc')
    .execute()

  return rows.map((row) => ({
    ...row,
    fileCount: Number(row.fileCount),
    newCount: Number(row.newCount),
    hasExternal: Boolean(row.hasExternal),
    joined: Boolean(row.joined),
  }))
}
export function suggestProjects(
  db: Db,
  userId: string,
  query: string,
  includeArchived = false,
) {
  return db
    .selectFrom('artifact_containers as c')
    .innerJoin('users as access_viewer', (join) =>
      join.on('access_viewer.id', '=', userId),
    )
    .select(['c.id', 'c.name'])
    .where(projectInReachSql('c', userId))
    .where(projectAccessAllowedSql('c', 'access_viewer'))
    .$if(!includeArchived, (q) => q.where('c.archived_at', 'is', null))
    .where(sql<boolean>`instr(lower(c.name),lower(${query}))>0`)
    .orderBy('c.updated_at', 'desc')
    .orderBy('c.id')
    .limit(3)
    .execute()
}

export async function listJoinedProjectsForDropdown(
  db: Db,
  user: SessionUser,
  limit: number,
) {
  const rows = await db
    .selectFrom('project_members as pm')
    .innerJoin('artifact_containers as c', 'c.id', 'pm.container_id')
    .innerJoin('workspaces as w', 'w.id', 'c.workspace_id')
    .select([
      'c.id',
      'c.name',
      'c.workspace_id as workspaceId',
      sql<string>`coalesce(w.name, w.hd)`.as('workspaceName'),
      'c.updated_at as updatedAt',
      ...projectFileCounts(db, user.id, sql`pm.last_seen_at`, nowIso()),
    ])
    .where('pm.user_id', '=', user.id)
    .where('c.kind', '=', 'project')
    .where('c.archived_at', 'is', null)
    .where(projectActionAllowedSql('c', user, 'project.view'))
    .orderBy('c.updated_at', 'desc')
    .limit(limit)
    .execute()
  return rows.map((r) => ({
    ...r,
    workspaceName:
      r.workspaceId === user.workspaceId ? undefined : r.workspaceName,
    fileCount: Number(r.fileCount),
    newCount: Number(r.newCount),
  }))
}
function participantsWithAccessQuery(db: Db, containerId: string) {
  return db
    .selectFrom('project_members as pm')
    .innerJoin('users as u', 'u.id', 'pm.user_id')
    .innerJoin('artifact_containers as c', 'c.id', 'pm.container_id')
    .where('pm.container_id', '=', containerId)
    .where(projectActionAllowedSql('c', { row: 'u' }, 'project.view'))
}

export async function countProjectParticipants(db: Db, containerId: string) {
  const row = await participantsWithAccessQuery(db, containerId)
    .select(sql<number>`count(*)`.as('count'))
    .executeTakeFirst()
  return Number(row?.count ?? 0)
}

export async function listProjectParticipants(
  db: Db,
  containerId: string,
  limit: number,
) {
  return await participantsWithAccessQuery(db, containerId)
    .select(['u.id', 'u.name', 'u.email', 'u.image'])
    .orderBy('pm.joined_at', 'desc')
    .limit(limit)
    .execute()
}
