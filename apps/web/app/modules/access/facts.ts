import { sql, type Kysely, type RawBuilder } from 'kysely'
import { displayTitleSql } from '~/lib/display-title-sql.server'
import { lowerEmail } from '~/lib/grant-emails.server'
import type { PlanTier } from '~/lib/plan-tier'
import { planInTierSql } from '~/lib/plan-tier-sql.server'
import type { ProjectShareRole, Visibility } from '~/lib/shareable-types'
import type { DB } from '~/types/db'
import { activeWorkspaceAdminSql } from './workspace-admin'
import { workspaceAccessRevokedSql } from './revocation'
import {
  projectActionAllowedSql,
  projectRoleAllows,
  projectRoleFromRank,
  projectRoleRankSql,
} from './roles'
import { linkExpiryShape } from '~/lib/link-expiry-sql'

export async function isWorkspaceAccessRevoked(
  db: Kysely<DB>,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  const row = await db
    .selectFrom('users as access_revoked_user')
    .select('access_revoked_user.id')
    .where('access_revoked_user.id', '=', userId)
    .where(
      sql<boolean>`(
        EXISTS (
          SELECT 1
          FROM workspace_members access_revoked_member
          WHERE access_revoked_member.workspace_id = ${workspaceId}
            AND access_revoked_member.user_id = ${userId}
            AND access_revoked_member.status = 'removed'
        )
        OR (
          access_revoked_user.kind = 'bot'
          AND access_revoked_user.bot_stopped_at IS NOT NULL
        )
      )`,
    )
    .executeTakeFirst()
  return row !== undefined
}

export function shareableNamed(
  db: Kysely<DB>,
  shareableId: string,
): Promise<{ workspaceId: string; name: string } | undefined> {
  return db
    .selectFrom('shareables')
    .select([
      'workspace_id as workspaceId',
      displayTitleSql('shareables').as('name'),
    ])
    .where('id', '=', shareableId)
    .executeTakeFirst()
}

export function shareableTitleSql(id: RawBuilder<unknown>): RawBuilder<string> {
  return sql`(SELECT ${displayTitleSql('shareables')} FROM shareables WHERE id = ${id})`
}

export function workspaceFilesNamedSql(
  workspaceId: string,
  text: string,
): RawBuilder<unknown> {
  return sql`SELECT id FROM shareables
    WHERE workspace_id = ${workspaceId}
      AND instr(lower(${displayTitleSql('shareables')}), lower(${text})) > 0`
}

export async function isActiveShareableOwner(
  db: Kysely<DB>,
  shareable: { owner_user_id: string; workspace_id: string },
  userId: string,
): Promise<boolean> {
  return (
    shareable.owner_user_id === userId &&
    !(await isWorkspaceAccessRevoked(db, shareable.workspace_id, userId))
  )
}

export async function shareableVisibility(
  db: Kysely<DB>,
  shareableId: string,
): Promise<Visibility> {
  const shareable = await db
    .selectFrom('shareables')
    .select('visibility')
    .where('id', '=', shareableId)
    .executeTakeFirstOrThrow()
  return shareable.visibility
}

export type ViewerAccessFacts = {
  visibility: Visibility
  viewerUserId: string | null
  ownerUserId: string
  viewerWorkspaceId: string | null
  artifactWorkspaceId: string
  viewerEmailVerified: boolean
  anonymousLinkAllowed: boolean
  isWorkspaceAdmin: boolean
  hasShareableGrant: boolean
  containerKind: 'project' | 'inbox' | null
  containerBaseVisibility: 'workspace' | 'private' | null
  isProjectCreator: boolean
  isProjectAdmin: boolean
  hasProjectGrant: boolean
  projectRole?: ProjectShareRole | null
  workspaceAccessRevoked: boolean
}

export type ViewerAccessFactsRow = ProjectAccessFactsRow & {
  visibility: Visibility
  owner_user_id: string
  artifact_workspace_id: string
  anonymous_link_allowed: number
  link_suspended: number
  is_workspace_admin: number
  has_shareable_grant: number
}

export type LoadedViewerAccessFacts = ViewerAccessFacts & {
  linkSuspended: boolean
}

export type ProjectAccessFacts = {
  viewerUserId: string | null
  viewerWorkspaceId: string | null
  viewerEmailVerified: boolean
  containerKind: 'project' | 'inbox' | null
  containerWorkspaceId: string | null
  containerBaseVisibility: 'workspace' | 'private' | null
  containerArchived: boolean
  isProjectCreator: boolean
  isProjectAdmin: boolean
  hasProjectGrant: boolean
  projectRole: ProjectShareRole | null
  workspaceAccessRevoked: boolean
}

export type ProjectAccessFactsRow = {
  access_viewer_user_id: string | null
  access_viewer_workspace_id: string | null
  access_viewer_email_verified: number | null
  access_container_kind: 'project' | 'inbox' | null
  access_container_workspace_id: string | null
  access_container_base_visibility: 'workspace' | 'private' | null
  access_container_archived_at: string | null
  access_is_project_creator: number
  access_is_project_admin: number
  access_has_project_grant: number
  access_project_role_rank: number
  access_workspace_access_revoked: number
}

/**
 * Fact projection shared by the single-artifact loader and set-oriented list
 * queries. The caller owns the two aliases and joins the viewer from a trusted
 * user id; no session email or workspace value participates in these facts.
 */
export function projectAccessFactSelections(
  containerAlias: string,
  viewerAlias: string,
  accessWorkspaceAlias = containerAlias,
) {
  const container = (column: string) => sql.ref(`${containerAlias}.${column}`)
  const viewer = (column: string) => sql.ref(`${viewerAlias}.${column}`)
  const accessWorkspace = (column: string) =>
    sql.ref(`${accessWorkspaceAlias}.${column}`)

  return [
    sql<string | null>`${viewer('id')}`.as('access_viewer_user_id'),
    sql<string | null>`${viewer('workspace_id')}`.as(
      'access_viewer_workspace_id',
    ),
    sql<number | null>`${viewer('email_verified')}`.as(
      'access_viewer_email_verified',
    ),
    sql<'project' | 'inbox' | null>`${container('kind')}`.as(
      'access_container_kind',
    ),
    sql<string | null>`${container('workspace_id')}`.as(
      'access_container_workspace_id',
    ),
    sql<'workspace' | 'private' | null>`${container('base_visibility')}`.as(
      'access_container_base_visibility',
    ),
    sql<string | null>`${container('archived_at')}`.as(
      'access_container_archived_at',
    ),
    sql<number>`CASE WHEN ${container('kind')} = 'project'
      AND ${container('created_by_id')} = ${viewer('id')}
      AND ${viewer('workspace_id')} = ${container('workspace_id')}
      THEN 1 ELSE 0 END`.as('access_is_project_creator'),
    sql<number>`CASE WHEN ${workspaceAccessRevokedSql(
      accessWorkspace('workspace_id'),
      viewer('id'),
    )} THEN 1 ELSE 0 END`.as('access_workspace_access_revoked'),
    sql<number>`(
      ${container('kind')} = 'project'
      AND ${viewer('workspace_id')} = ${container('workspace_id')}
      AND ${activeWorkspaceAdminSql({
        workspaceId: container('workspace_id'),
        userId: viewer('id'),
      })}
    )`.as('access_is_project_admin'),
    sql<number>`EXISTS(
      SELECT 1 FROM project_share_defaults access_psd
      WHERE access_psd.project_container_id = ${container('id')}
        AND ${lowerEmail('access_psd.email')} = ${lowerEmail(
          `${viewerAlias}.email`,
        )}
    )`.as('access_has_project_grant'),
    sql<number>`CASE WHEN ${container('kind')} = 'project'
      THEN ${projectRoleRankSql(containerAlias, { row: viewerAlias })}
      ELSE 0 END`.as('access_project_role_rank'),
  ] as const
}

export function projectAccessFactsFromRow(
  row: ProjectAccessFactsRow,
): ProjectAccessFacts {
  return {
    viewerUserId: row.access_viewer_user_id,
    viewerWorkspaceId: row.access_viewer_workspace_id,
    viewerEmailVerified: row.access_viewer_email_verified === 1,
    containerKind: row.access_container_kind,
    containerWorkspaceId: row.access_container_workspace_id,
    containerBaseVisibility: row.access_container_base_visibility,
    containerArchived: row.access_container_archived_at !== null,
    isProjectCreator: row.access_is_project_creator === 1,
    isProjectAdmin: row.access_is_project_admin === 1,
    hasProjectGrant: row.access_has_project_grant === 1,
    projectRole: projectRoleFromRank(row.access_project_role_rank),
    workspaceAccessRevoked: row.access_workspace_access_revoked === 1,
  }
}

/** Pure project-list decision; intentionally does not govern agent scope. */
export function projectAccessAllowed(
  projectFacts: ProjectAccessFacts,
): boolean {
  if (!projectFacts.viewerUserId || projectFacts.containerKind !== 'project')
    return false
  return (
    (projectFacts.viewerWorkspaceId === projectFacts.containerWorkspaceId ||
      !projectFacts.containerArchived) &&
    projectRoleAllows(projectFacts.projectRole, 'project.view')
  )
}

/**
 * Set-oriented equivalent of projectAccessAllowed. The aliases must identify
 * artifact_containers and the database-owned viewer row respectively.
 */
export function projectAccessAllowedSql(
  containerAlias: string,
  viewerAlias: string,
) {
  const container = (column: string) => sql.ref(`${containerAlias}.${column}`)
  const viewer = (column: string) => sql.ref(`${viewerAlias}.${column}`)
  return sql<boolean>`(
    ${viewer('id')} IS NOT NULL
    AND ${container('kind')} = 'project'
    AND (
      ${viewer('workspace_id')} = ${container('workspace_id')}
      OR ${container('archived_at')} IS NULL
    )
    AND ${projectActionAllowedSql(
      containerAlias,
      { row: viewerAlias },
      'project.view',
    )}
  )`
}

export function activeLinkExpiry(
  now: string,
  column = 'shareables.link_expires_at',
) {
  const ref = sql.ref(column)
  return sql<boolean>`(${ref} IS NULL OR (
    ${linkExpiryShape(sql, ref)}
    AND julianday(${ref}) > julianday(${now})
  ))`
}

export function anonymousLinkAllowedSql(now: string) {
  return sql<boolean>`(
    shareables.visibility = 'link'
    AND shareables.link_suspended_at IS NULL
    AND ${activeLinkExpiry(now)}
    AND EXISTS (
      SELECT 1
      FROM workspaces open_link_workspace
      WHERE open_link_workspace.id = shareables.workspace_id
        AND open_link_workspace.link_sharing_enabled = 1
    )
  )`
}

export function canOpenSql(input: {
  viewerUserId: string | null
  now: string
}) {
  return openOrListSql(input, false)
}

export function canListSql(input: { viewerUserId: string; now: string }) {
  return openOrListSql(input, true)
}

export function userCanOpenShareableSql(input: {
  shareableId: string | ReturnType<typeof sql.ref>
  userId: string | ReturnType<typeof sql.ref>
  now: string
}): RawBuilder<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM shareables
    WHERE shareables.id = ${input.shareableId}
      AND ${openOrListSql({ viewerUserId: input.userId, now: input.now }, false)}
  )`
}

export function shareableWorkspaceInTierSql(
  shareableId: ReturnType<typeof sql.ref>,
  tiers: readonly [PlanTier, ...PlanTier[]],
): RawBuilder<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM shareables
    JOIN workspaces ON workspaces.id = shareables.workspace_id
    WHERE shareables.id = ${shareableId}
      AND ${planInTierSql('workspaces.plan', tiers)}
  )`
}

function openOrListSql(
  input: {
    viewerUserId: string | null | ReturnType<typeof sql.ref>
    now: string
  },
  listing: boolean,
) {
  const linkHolder = listing
    ? sql<boolean>`EXISTS (
        SELECT 1
        FROM users list_viewer
        WHERE list_viewer.id = ${input.viewerUserId}
          AND list_viewer.workspace_id = shareables.workspace_id
          AND NOT ${workspaceAccessRevokedSql(
            sql.ref('shareables.workspace_id'),
            sql.ref('list_viewer.id'),
          )}
      )`
    : sql<boolean>`1 = 1`
  const workspaceAdmin = (
    workspace: ReturnType<typeof sql.ref>,
  ) => sql<boolean>`(
    open_viewer.workspace_id = ${workspace}
    AND ${activeWorkspaceAdminSql({
      workspaceId: workspace,
      userId: sql.ref('open_viewer.id'),
    })}
  )`
  return sql<boolean>`(
    COALESCE(${anonymousLinkAllowedSql(input.now)} AND ${linkHolder}, 0)
    OR EXISTS (
      SELECT 1
      FROM users open_viewer
      LEFT JOIN artifact_containers open_container
        ON open_container.id = shareables.container_id
        AND open_container.kind = 'project'
      WHERE open_viewer.id = ${input.viewerUserId}
        AND (
          (
            (
              shareables.owner_user_id = open_viewer.id
              OR (
                shareables.visibility = 'workspace'
                AND open_viewer.workspace_id = shareables.workspace_id
              )
            )
            AND NOT ${workspaceAccessRevokedSql(
              sql.ref('shareables.workspace_id'),
              sql.ref('open_viewer.id'),
            )}
          )
          OR (
            shareables.visibility = 'link'
            AND ${workspaceAdmin(sql.ref('shareables.workspace_id'))}
          )
          OR (
            shareables.visibility = 'project'
            AND ${projectActionAllowedSql(
              'open_container',
              { row: 'open_viewer' },
              'project.view',
            )}
          )
          OR (
            open_viewer.email_verified = 1
            AND EXISTS (
              SELECT 1
              FROM shareable_grants open_grant
              WHERE open_grant.shareable_id = shareables.id
                AND ${lowerEmail('open_grant.granted_email')} = ${lowerEmail(
                  'open_viewer.email',
                )}
            )
            AND NOT ${workspaceAccessRevokedSql(
              sql.ref('shareables.workspace_id'),
              sql.ref('open_viewer.id'),
            )}
          )
        )
    )
  )`
}

export function viewerAccessAllowed(viewer: ViewerAccessFacts): boolean {
  if (viewer.visibility === 'link' && viewer.anonymousLinkAllowed) return true
  if (!viewer.viewerUserId) return false
  if (
    viewer.viewerUserId === viewer.ownerUserId &&
    !viewer.workspaceAccessRevoked
  )
    return true
  if (viewer.visibility === 'link' && viewer.isWorkspaceAdmin) return true
  if (
    viewer.visibility === 'workspace' &&
    viewer.viewerWorkspaceId === viewer.artifactWorkspaceId &&
    !viewer.workspaceAccessRevoked
  )
    return true
  if (
    viewer.visibility === 'project' &&
    viewer.containerKind === 'project' &&
    projectRoleAllows(viewer.projectRole, 'project.view')
  )
    return true
  return (
    viewer.viewerEmailVerified &&
    viewer.hasShareableGrant &&
    !viewer.workspaceAccessRevoked
  )
}

export function viewerAccessFactsQuery(
  db: Kysely<DB>,
  input: { viewerUserId: string | null; now: string },
) {
  return db
    .selectFrom('shareables')
    .leftJoin(
      'artifact_containers as access_container',
      'access_container.id',
      'shareables.container_id',
    )
    .leftJoin('users as access_viewer', (join) =>
      join.on(
        sql<boolean>`${sql.ref('access_viewer.id')} = ${input.viewerUserId}`,
      ),
    )
    .select([
      'shareables.visibility',
      'shareables.owner_user_id',
      'shareables.workspace_id as artifact_workspace_id',
      ...projectAccessFactSelections(
        'access_container',
        'access_viewer',
        'shareables',
      ),
      sql<number>`CASE WHEN ${anonymousLinkAllowedSql(input.now)} THEN 1 ELSE 0 END`.as(
        'anonymous_link_allowed',
      ),
      sql<number>`CASE WHEN shareables.visibility = 'link'
        AND shareables.link_suspended_at IS NOT NULL
        AND EXISTS(
          SELECT 1 FROM workspaces link_workspace
          WHERE link_workspace.id = shareables.workspace_id
            AND link_workspace.link_sharing_enabled = 1
        )
        THEN 1 ELSE 0 END`.as('link_suspended'),
      sql<number>`(
        access_viewer.workspace_id = shareables.workspace_id
        AND ${activeWorkspaceAdminSql({
          workspaceId: sql.ref('shareables.workspace_id'),
          userId: sql.ref('access_viewer.id'),
        })}
      )`.as('is_workspace_admin'),
      sql<number>`EXISTS(
        SELECT 1 FROM shareable_grants sg
        WHERE sg.shareable_id = shareables.id
          AND ${lowerEmail('sg.granted_email')} = ${lowerEmail('access_viewer.email')}
      )`.as('has_shareable_grant'),
    ])
}

/**
 * Load the database-owned facts used by the viewer authorization policy.
 *
 * The caller supplies only identity and time. Viewer workspace, email, and
 * verification state are read from the user row so callers cannot accidentally
 * authorize from stale session attributes.
 */
export async function facts(
  db: Kysely<DB>,
  input: {
    shareableId: string
    viewerUserId: string | null
    now: string
  },
): Promise<LoadedViewerAccessFacts | null> {
  const row = (await viewerAccessFactsQuery(db, input)
    .where('shareables.id', '=', input.shareableId)
    .executeTakeFirst()) as ViewerAccessFactsRow | undefined
  return row ? viewerAccessFactsFromRow(row) : null
}

export function viewerAccessFactsFromRow(
  row: ViewerAccessFactsRow,
): LoadedViewerAccessFacts {
  const projectFacts = projectAccessFactsFromRow(row)
  return {
    visibility: row.visibility,
    viewerUserId: projectFacts.viewerUserId,
    ownerUserId: row.owner_user_id,
    viewerWorkspaceId: projectFacts.viewerWorkspaceId,
    artifactWorkspaceId: row.artifact_workspace_id,
    viewerEmailVerified: projectFacts.viewerEmailVerified,
    anonymousLinkAllowed: row.anonymous_link_allowed === 1,
    linkSuspended: row.link_suspended === 1,
    isWorkspaceAdmin: row.is_workspace_admin === 1,
    hasShareableGrant: row.has_shareable_grant === 1,
    containerKind: projectFacts.containerKind,
    containerBaseVisibility: projectFacts.containerBaseVisibility,
    isProjectCreator: projectFacts.isProjectCreator,
    isProjectAdmin: projectFacts.isProjectAdmin,
    hasProjectGrant: projectFacts.hasProjectGrant,
    projectRole: projectFacts.projectRole,
    workspaceAccessRevoked: projectFacts.workspaceAccessRevoked,
  }
}
