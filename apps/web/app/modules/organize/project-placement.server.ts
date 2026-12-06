import { type Kysely, sql, type RawBuilder, type Compilable } from 'kysely'
import type { DB } from '~/types/db'
import {
  projectPlacementSql,
  workspaceAccessRevokedSql,
} from '~/modules/access'
import {
  type ShareableViewer,
  type ProjectSummary,
  projectSummaryQuery,
  toProjectSummary,
  getOrCreateInboxContainerId,
} from './projects.server'

/** Reuse the batch assertion receipt; a denied predicate aborts the D1 batch. */
export function placementAssertionQueries(
  db: Kysely<DB>,
  workspaceId: string,
  shareableId: string,
  predicate: RawBuilder<boolean>,
  now: string,
): Compilable<unknown>[] {
  return [
    db.insertInto('link_publication_attempts').values({
      workspace_id: workspaceId,
      shareable_id: shareableId,
      published_at: now,
      window_start: now,
      daily_limit: 0,
      limit_applies: 0,
      consumed: sql<number>`CASE WHEN ${predicate} THEN 1 ELSE 0 END`,
    }),
    db
      .deleteFrom('link_publication_attempts')
      .where('workspace_id', '=', workspaceId)
      .where('shareable_id', '=', shareableId),
  ]
}

export async function listPlacementProjects(
  db: Kysely<DB>,
  workspaceId: string,
  viewer: ShareableViewer,
): Promise<ProjectSummary[]> {
  const rows = await projectSummaryQuery(db, workspaceId, viewer)
    .where(projectPlacementSql({ ...viewer, workspaceId }, sql.ref('c.id')))
    .orderBy('file_updated_at', 'desc')
    .orderBy('c.created_at', 'desc')
    .execute()
  return rows.map(toProjectSummary)
}

export async function resolveUploadContainer(
  db: Kysely<DB>,
  user: { id: string; workspaceId: string },
  containerId: string | null,
  now: string,
): Promise<
  | {
      kind: 'ok'
      containerId: string
      containerKind: 'inbox' | 'project'
      workspaceId: string
    }
  | { kind: 'invalid-container' }
> {
  if (!containerId) {
    const owner = await db
      .selectFrom('users')
      .select('id')
      .where('id', '=', user.id)
      .where('kind', '=', 'human')
      .where(
        sql<boolean>`NOT ${workspaceAccessRevokedSql(user.workspaceId, user.id)}`,
      )
      .executeTakeFirst()
    if (!owner) return { kind: 'invalid-container' }

    return {
      kind: 'ok',
      containerId: await getOrCreateInboxContainerId(
        db,
        user.workspaceId,
        user.id,
        now,
      ),
      containerKind: 'inbox',
      workspaceId: user.workspaceId,
    }
  }

  const project = await db
    .selectFrom('artifact_containers')
    .select('id')
    .where('id', '=', containerId)
    .where('workspace_id', '=', user.workspaceId)
    .where('kind', '=', 'project')
    .where('archived_at', 'is', null)
    .where(projectPlacementSql(user, containerId))
    .executeTakeFirst()
  if (!project) return { kind: 'invalid-container' }

  return {
    kind: 'ok',
    containerId: project.id,
    containerKind: 'project',
    workspaceId: user.workspaceId,
  }
}

export async function canPlaceIntoProject(
  db: Kysely<DB>,
  user: { id: string; workspaceId: string },
  projectId: string,
): Promise<boolean> {
  return Boolean(
    await db
      .selectFrom('artifact_containers')
      .select('id')
      .where('id', '=', projectId)
      .where(projectPlacementSql(user, projectId))
      .executeTakeFirst(),
  )
}
