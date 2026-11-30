import { sql, type Kysely, type RawBuilder } from 'kysely'
import { nanoid } from 'nanoid'
import { normalizeGrantEmail } from '~/lib/grant-emails'
import { lowerEmail } from '~/lib/grant-emails.server'
import { nowIso } from '~/lib/datetime'
import type {
  ProjectBaseVisibility,
  ProjectShareRole,
} from '~/lib/shareable-types'
import { grantMatchEmail } from '~/services/access.server'
import {
  projectAccessAllowedSql,
  visibleShareables,
  workspaceAccessRevokedSql,
  type ProjectAccess,
} from '~/modules/access'
import type { DB } from '~/types/db'
import { planInTierSql } from '~/lib/plan-tier-sql.server'

export const INBOX_CONTAINER_NAME = '未整理'

export async function countActiveProjects(
  db: Kysely<DB>,
  workspaceId: string,
): Promise<number> {
  const row = await db
    .selectFrom('artifact_containers')
    .select(({ fn }) => fn.countAll<number>().as('count'))
    .where('workspace_id', '=', workspaceId)
    .where('kind', '=', 'project')
    .where('archived_at', 'is', null)
    .executeTakeFirstOrThrow()
  return Number(row.count)
}

export type ProjectSummary = {
  id: string
  name: string
  description: string | null
  baseVisibility: ProjectBaseVisibility
  fileCount: number
  createdById: string | null
  createdByName: string | null
  createdByEmail: string | null
  createdByImage: string | null
  fileUpdatedAt: string | null
  archivedAt: string | null
  createdAt: string
  updatedAt: string
}

export type SharedProjectSummary = {
  id: string
  workspaceId: string
  sourceWorkspaceHd: string | null
  sourceWorkspaceName: string
  createdByEmail: string | null
  name: string
  description: string | null
  baseVisibility: ProjectBaseVisibility
  fileCount: number
  fileUpdatedAt: string | null
  createdAt: string
  updatedAt: string
}

export type ProjectSummaryRow = {
  id: string
  name: string
  description: string | null
  base_visibility: ProjectBaseVisibility
  created_by_id: string | null
  created_by_name: string | null
  created_by_email: string | null
  created_by_image: string | null
  file_count: number | string | bigint | null
  file_updated_at: string | null
  archived_at: string | null
  created_at: string
  updated_at: string
}

type SharedProjectSummaryRow = {
  id: string
  workspace_id: string
  source_workspace_hd: string | null
  source_workspace_name: string
  created_by_email: string | null
  name: string
  description: string | null
  base_visibility: ProjectBaseVisibility
  file_count: number | string | bigint | null
  file_updated_at: string | null
  created_at: string
  updated_at: string
}

export type ShareableViewer = {
  id: string
  email: string
  emailVerified: boolean
}

export function normalizeProjectName(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed.slice(0, 120) : null
}

export function normalizeProjectDescription(value: unknown): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed.slice(0, 500) : null
}

export function parseProjectBaseVisibility(
  value: unknown,
): ProjectBaseVisibility {
  return value === 'private' ? 'private' : 'workspace'
}

export function toProjectSummary(row: ProjectSummaryRow): ProjectSummary {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    baseVisibility: row.base_visibility,
    fileCount: Number(row.file_count ?? 0),
    createdById: row.created_by_id,
    createdByName: row.created_by_name,
    createdByEmail: row.created_by_email,
    createdByImage: row.created_by_image,
    fileUpdatedAt: row.file_updated_at,
    archivedAt: row.archived_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function toSharedProjectSummary(
  row: SharedProjectSummaryRow,
): SharedProjectSummary {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    sourceWorkspaceHd: row.source_workspace_hd,
    sourceWorkspaceName: row.source_workspace_name,
    createdByEmail: row.created_by_email,
    name: row.name,
    description: row.description,
    baseVisibility: row.base_visibility,
    fileCount: Number(row.file_count ?? 0),
    fileUpdatedAt: row.file_updated_at,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

export function insertInboxContainerQuery(
  db: Kysely<DB>,
  id: string,
  workspaceId: string,
  ownerUserId: string,
  now: string,
) {
  return db
    .insertInto('artifact_containers')
    .values({
      id,
      workspace_id: workspaceId,
      kind: 'inbox',
      owner_user_id: ownerUserId,
      created_by_id: ownerUserId,
      name: INBOX_CONTAINER_NAME,
      description: null,
      archived_at: null,
      created_at: now,
      updated_at: now,
    })
    .onConflict((oc) => oc.doNothing())
}

export async function getOrCreateInboxContainerId(
  db: Kysely<DB>,
  workspaceId: string,
  ownerUserId: string,
  now: string,
): Promise<string> {
  const existing = await db
    .selectFrom('artifact_containers')
    .select('id')
    .where('workspace_id', '=', workspaceId)
    .where('kind', '=', 'inbox')
    .where('owner_user_id', '=', ownerUserId)
    .executeTakeFirst()
  if (existing) return existing.id

  const id = nanoid()
  const inserted = await insertInboxContainerQuery(
    db,
    id,
    workspaceId,
    ownerUserId,
    now,
  )
    .returning('id')
    .executeTakeFirst()
  if (inserted) return inserted.id

  const created = await db
    .selectFrom('artifact_containers')
    .select('id')
    .where('workspace_id', '=', workspaceId)
    .where('kind', '=', 'inbox')
    .where('owner_user_id', '=', ownerUserId)
    .executeTakeFirstOrThrow()
  return created.id
}

export function projectSummaryQuery(
  db: Kysely<DB>,
  workspaceId: string,
  viewer: ShareableViewer,
  archived: boolean | 'any' = false,
) {
  const files = visibleShareables(
    db,
    { kind: 'listedProject', viewerUserId: viewer.id, container: 'c.id' },
    nowIso(),
  )
  return db
    .selectFrom('artifact_containers as c')
    .leftJoin('users as u', 'u.id', 'c.created_by_id')
    .select([
      'c.id',
      'c.name',
      'c.description',
      'c.base_visibility',
      'c.created_by_id',
      'c.archived_at',
      'c.created_at',
      'c.updated_at',
      'u.name as created_by_name',
      'u.email as created_by_email',
      'u.image as created_by_image',
      files
        .select((eb) => eb.fn.count<number>('shareables.id').as('count'))
        .as('file_count'),
      files
        .select((eb) => eb.fn.max<string>('shareables.activity_at').as('at'))
        .as('file_updated_at'),
    ])
    .where('c.workspace_id', '=', workspaceId)
    .where('c.kind', '=', 'project')
    .$if(archived !== 'any', (qb) =>
      qb.where('c.archived_at', archived ? 'is not' : 'is', null),
    )
    .where(
      sql<boolean>`EXISTS (
        SELECT 1 FROM users access_viewer
        WHERE access_viewer.id = ${viewer.id}
          AND ${projectAccessAllowedSql('c', 'access_viewer')}
      )`,
    )
}

export async function listWorkspaceProjects(
  db: Kysely<DB>,
  workspaceId: string,
  viewer: ShareableViewer,
): Promise<(ProjectSummary & { fileMutationAt: string | null })[]> {
  const rows = await projectSummaryQuery(db, workspaceId, viewer)
    .select(
      visibleShareables(
        db,
        { kind: 'listedProject', viewerUserId: viewer.id, container: 'c.id' },
        nowIso(),
      )
        .select((eb) => eb.fn.max<string>('shareables.updated_at').as('at'))
        .as('file_mutation_at'),
    )
    .orderBy('file_updated_at', 'desc')
    .orderBy('c.created_at', 'desc')
    .execute()

  return rows.map((row) => ({
    ...toProjectSummary(row),
    fileMutationAt: row.file_mutation_at,
  }))
}

export async function listMyProjects(
  db: Kysely<DB>,
  userId: string,
  workspaceId: string,
  limit?: number,
): Promise<{ id: string; name: string }[]> {
  let query = db
    .selectFrom('artifact_containers as c')
    .select(['c.id', 'c.name'])
    .where('c.workspace_id', '=', workspaceId)
    .where('c.kind', '=', 'project')
    .where('c.archived_at', 'is', null)
    .where('c.created_by_id', '=', userId)
    .where(sql<boolean>`NOT ${workspaceAccessRevokedSql(workspaceId, userId)}`)
    .orderBy('c.updated_at', 'desc')
  if (limit !== undefined) query = query.limit(limit)
  return await query.execute()
}

export async function listArchivedWorkspaceProjects(
  db: Kysely<DB>,
  workspaceId: string,
  viewer: ShareableViewer,
): Promise<ProjectSummary[]> {
  const rows = await projectSummaryQuery(db, workspaceId, viewer, true)
    .orderBy('c.archived_at', 'desc')
    .orderBy('c.created_at', 'desc')
    .execute()

  return rows.map(toProjectSummary)
}

export async function findWorkspaceProject(
  db: Kysely<DB>,
  workspaceId: string,
  projectId: string,
  viewer: ShareableViewer,
): Promise<ProjectSummary | null> {
  const row = await projectSummaryQuery(db, workspaceId, viewer)
    .where('c.id', '=', projectId)
    .executeTakeFirst()

  return row ? toProjectSummary(row) : null
}

export async function findWorkspaceProjectAnyState(
  db: Kysely<DB>,
  workspaceId: string,
  projectId: string,
  viewer: ShareableViewer,
): Promise<ProjectSummary | null> {
  const row = await projectSummaryQuery(db, workspaceId, viewer, 'any')
    .where('c.id', '=', projectId)
    .executeTakeFirst()

  return row ? toProjectSummary(row) : null
}

function sharedProjectSummaryQuery(db: Kysely<DB>, viewer: ShareableViewer) {
  const files = visibleShareables(
    db,
    { kind: 'listedProject', viewerUserId: viewer.id, container: 'c.id' },
    nowIso(),
  )
  return db
    .selectFrom('artifact_containers as c')
    .innerJoin('workspaces as w', 'w.id', 'c.workspace_id')
    .leftJoin('users as creator', 'creator.id', 'c.created_by_id')
    .select([
      'c.id',
      'c.workspace_id',
      'c.name',
      'c.description',
      'c.base_visibility',
      'c.created_at',
      'c.updated_at',
      'w.hd as source_workspace_hd',
      'creator.email as created_by_email',
      sql<string>`coalesce(w.name, w.hd)`.as('source_workspace_name'),
      files
        .select((eb) => eb.fn.count<number>('shareables.id').as('count'))
        .as('file_count'),
      files
        .select((eb) => eb.fn.max<string>('shareables.activity_at').as('at'))
        .as('file_updated_at'),
    ])
    .where('c.kind', '=', 'project')
    .where('c.archived_at', 'is', null)
    .where(({ exists, selectFrom }) =>
      exists(
        selectFrom('project_share_defaults as d')
          .select('d.id')
          .whereRef('d.project_container_id', '=', 'c.id')
          .where(lowerEmail('d.email'), '=', grantMatchEmail(viewer)),
      ),
    )
}

export async function listSharedProjects(
  db: Kysely<DB>,
  viewer: ShareableViewer & { workspaceId: string },
): Promise<SharedProjectSummary[]> {
  const rows = await sharedProjectSummaryQuery(db, viewer)
    .where('c.workspace_id', '!=', viewer.workspaceId)
    .orderBy('file_updated_at', 'desc')
    .orderBy('c.created_at', 'desc')
    .execute()

  return rows.map(toSharedProjectSummary)
}

export async function findSharedProjectForViewer(
  db: Kysely<DB>,
  projectId: string,
  viewer: ShareableViewer,
): Promise<SharedProjectSummary | null> {
  const row = await sharedProjectSummaryQuery(db, viewer)
    .where('c.id', '=', projectId)
    .executeTakeFirst()

  return row ? toSharedProjectSummary(row) : null
}

export type ProjectPage =
  | { kind: 'member'; project: ProjectSummary; access: ProjectAccess }
  | { kind: 'shared'; project: SharedProjectSummary; access: ProjectAccess }

function mintProjectAccess(projectId: string, viewerUserId: string) {
  return { projectId, viewerUserId } as ProjectAccess
}

export async function findProjectPage(
  db: Kysely<DB>,
  viewer: ShareableViewer & { workspaceId: string },
  projectId: string,
): Promise<ProjectPage | null> {
  const project = await findWorkspaceProject(
    db,
    viewer.workspaceId,
    projectId,
    viewer,
  )
  if (project)
    return {
      kind: 'member',
      project,
      access: mintProjectAccess(projectId, viewer.id),
    }
  const shared = await findSharedProjectForViewer(db, projectId, viewer)
  return shared
    ? {
        kind: 'shared',
        project: shared,
        access: mintProjectAccess(projectId, viewer.id),
      }
    : null
}

export async function getProjectShareRoleForEmail(
  db: Kysely<DB>,
  projectId: string,
  email: string,
): Promise<ProjectShareRole | null> {
  const row = await db
    .selectFrom('project_share_defaults as d')
    .innerJoin('artifact_containers as c', 'c.id', 'd.project_container_id')
    .select('d.role')
    .where('d.project_container_id', '=', projectId)
    .where('c.kind', '=', 'project')
    .where('c.archived_at', 'is', null)
    .where(lowerEmail('d.email'), '=', normalizeGrantEmail(email))
    .executeTakeFirst()

  return row?.role ?? null
}

export async function countProjectVisibilityArtifacts(
  db: Kysely<DB>,
  projectId: string,
): Promise<number> {
  const row = await db
    .selectFrom('shareables')
    .select((eb) => eb.fn.countAll<number>().as('count'))
    .where('container_id', '=', projectId)
    .where('visibility', '=', 'project')
    .executeTakeFirst()
  return Number(row?.count ?? 0)
}

export async function getProjectContainerWorkspaceId(
  db: Kysely<DB>,
  projectId: string,
): Promise<string | null> {
  const row = await db
    .selectFrom('artifact_containers')
    .select('workspace_id')
    .where('id', '=', projectId)
    .where('kind', '=', 'project')
    .where('archived_at', 'is', null)
    .executeTakeFirst()

  return row?.workspace_id ?? null
}

export async function canEditProjectContainer(
  db: Kysely<DB>,
  workspaceId: string,
  projectId: string,
  user: { id: string; email: string; emailVerified: boolean },
  options?: { managerRoleEnabled?: boolean },
): Promise<boolean> {
  const row = await db
    .selectFrom('artifact_containers as c')
    .select('c.id')
    .where('c.id', '=', projectId)
    .where(
      projectContainerEditAuthoritySql(workspaceId, projectId, user, options),
    )
    .executeTakeFirst()
  return row !== undefined
}

export function projectContainerEditAuthoritySql(
  workspaceId: string,
  projectId: string,
  actor: { id: string; email: string; emailVerified: boolean },
  options?: {
    managerRoleEnabled?: boolean
    requireManagerPolicyCurrent?: boolean
  },
): RawBuilder<boolean> {
  const managerEmail = actor.emailVerified
    ? normalizeGrantEmail(actor.email)
    : null
  const managerEnabled = options?.managerRoleEnabled === true
  const managerPolicyCurrent =
    options?.requireManagerPolicyCurrent !== true
      ? sql<boolean>`1 = 1`
      : sql<boolean>`EXISTS (
          SELECT 1
          FROM workspaces project_editor_manager_workspace
          WHERE project_editor_manager_workspace.id = project_editor_container.workspace_id
            AND project_editor_manager_workspace.plan != 'free'
            AND project_editor_manager_workspace.external_posting_enabled = 1
        )`
  return sql<boolean>`
    EXISTS (
      SELECT 1
      FROM artifact_containers project_editor_container
      WHERE project_editor_container.id = ${projectId}
        AND project_editor_container.workspace_id = ${workspaceId}
        AND project_editor_container.kind = 'project'
        AND project_editor_container.archived_at IS NULL
        AND (
          (
            project_editor_container.created_by_id = ${actor.id}
            AND EXISTS (
              SELECT 1
              FROM users project_editor_creator
              WHERE project_editor_creator.id = ${actor.id}
                AND project_editor_creator.workspace_id = project_editor_container.workspace_id
            )
            AND NOT ${workspaceAccessRevokedSql(
              sql.ref('project_editor_container.workspace_id'),
              actor.id,
            )}
          )
          OR EXISTS (
            SELECT 1
            FROM workspace_members project_editor_admin
            INNER JOIN workspaces project_editor_workspace
              ON project_editor_workspace.id = project_editor_admin.workspace_id
            WHERE project_editor_admin.workspace_id = project_editor_container.workspace_id
              AND project_editor_admin.user_id = ${actor.id}
              AND project_editor_admin.role IN ('owner', 'admin')
              AND project_editor_admin.status = 'active'
              AND ${planInTierSql('project_editor_workspace.plan', ['team'])}
          )
          OR (
            ${managerEnabled}
            AND ${managerEmail} IS NOT NULL
            AND ${managerPolicyCurrent}
            AND EXISTS (
              SELECT 1
              FROM project_share_defaults project_editor_manager
              WHERE project_editor_manager.project_container_id = project_editor_container.id
                AND project_editor_manager.role = 'manager'
                AND ${lowerEmail('project_editor_manager.email')} = ${managerEmail}
            )
          )
        )
    )`
}
