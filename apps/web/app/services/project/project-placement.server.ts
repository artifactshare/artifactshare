import { type Kysely, sql, type RawBuilder, type Compilable } from 'kysely'
import type { DB } from '~/types/db'
import { normalizeGrantEmail } from '~/lib/grant-emails'
import { lowerEmail } from '~/lib/grant-emails.server'
import { isExternalPostingEnabledForWorkspace } from '~/services/project/project-external-posting.server'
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

async function resolveCrossWorkspaceProjectContainer(
  db: Kysely<DB>,
  user: {
    id: string
    email?: string | null
    emailVerified: boolean
    workspaceId: string
  },
  containerId: string,
): Promise<
  | {
      kind: 'ok'
      containerId: string
      containerKind: 'project'
      workspaceId: string
      isExternalPosting: true
    }
  | { kind: 'invalid-container' }
> {
  const email = user.emailVerified ? normalizeGrantEmail(user.email) : null
  if (!email) return { kind: 'invalid-container' }

  const project = await db
    .selectFrom('artifact_containers as c')
    .select(['c.id', 'c.workspace_id'])
    .where('c.id', '=', containerId)
    .where('c.kind', '=', 'project')
    .where('c.archived_at', 'is', null)
    .where('c.workspace_id', '!=', user.workspaceId)
    .where(projectPlacementSql(user, sql.ref('c.id')))
    .where(({ exists, selectFrom }) =>
      exists(
        selectFrom('project_share_defaults as d')
          .select('d.id')
          .whereRef('d.project_container_id', '=', 'c.id')
          .where(lowerEmail('d.email'), '=', email)
          .where('d.role', 'in', ['contributor', 'manager']),
      ),
    )
    .executeTakeFirst()
  if (!project) return { kind: 'invalid-container' }

  if (!(await isExternalPostingEnabledForWorkspace(db, project.workspace_id))) {
    return { kind: 'invalid-container' }
  }

  return {
    kind: 'ok',
    containerId: project.id,
    containerKind: 'project',
    workspaceId: project.workspace_id,
    isExternalPosting: true,
  }
}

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
  user: {
    id: string
    email?: string | null
    emailVerified: boolean
    workspaceId: string
  },
  containerId: string | null,
  now: string,
): Promise<
  | {
      kind: 'ok'
      containerId: string
      containerKind: 'inbox' | 'project'
      workspaceId: string
      isExternalPosting: boolean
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
      isExternalPosting: false,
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
  if (!project) {
    return resolveCrossWorkspaceProjectContainer(db, user, containerId)
  }

  return {
    kind: 'ok',
    containerId: project.id,
    containerKind: 'project',
    workspaceId: user.workspaceId,
    isExternalPosting: false,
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
