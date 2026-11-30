import { type Kysely, sql, type RawBuilder, type Compilable } from 'kysely'
import type { DB } from '~/types/db'
import { normalizeGrantEmail } from '~/lib/grant-emails'
import { lowerEmail } from '~/lib/grant-emails.server'
import {
  isExternalPostingEnabledForWorkspace,
  externalPostingAllowedSql,
} from '~/services/project-external-posting.server'
import { workspaceAccessRevokedSql } from '~/modules/access'
import { planInTierSql } from '~/lib/plan-tier-sql.server'
import {
  type CliAuthority,
  cliWriteAuthority,
} from '~/lib/cli-authority-policy'
import { nowIso } from '~/lib/datetime'
import { publisherAuthoritySql } from './publisher-scope.server'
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

export function projectPlacementSql(
  user: { id: string; workspaceId: string },
  projectId: string | RawBuilder<unknown>,
  restrictedAgent = false,
): RawBuilder<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM artifact_containers placement_project
    JOIN workspaces placement_workspace ON placement_workspace.id = placement_project.workspace_id
    JOIN users placement_user ON placement_user.id = ${user.id}
    WHERE placement_project.id = ${projectId}
      AND placement_project.kind = 'project'
      AND placement_project.archived_at IS NULL
      AND NOT ${workspaceAccessRevokedSql(sql.ref('placement_project.workspace_id'), user.id)}
      AND (
        (placement_project.workspace_id = ${user.workspaceId} AND (
          placement_user.workspace_id = placement_project.workspace_id
          OR EXISTS (SELECT 1 FROM workspace_members placement_member
            WHERE placement_member.workspace_id = placement_project.workspace_id
              AND placement_member.user_id = placement_user.id AND placement_member.status = 'active')
        ) AND (
          placement_project.base_visibility = 'workspace'
          OR (${restrictedAgent ? 0 : 1} AND placement_user.kind = 'human' AND (
            placement_project.created_by_id = placement_user.id
            OR (${planInTierSql('placement_workspace.plan', ['team'])} AND EXISTS (
              SELECT 1 FROM workspace_members placement_admin
              WHERE placement_admin.workspace_id = placement_project.workspace_id
                AND placement_admin.user_id = placement_user.id
                AND placement_admin.status = 'active' AND placement_admin.role IN ('owner', 'admin')
            ))
          ))
          OR (placement_user.email_verified = 1 AND EXISTS (
            SELECT 1 FROM project_share_defaults placement_grant
            WHERE placement_grant.project_container_id = placement_project.id
              AND ${lowerEmail('placement_grant.email')} = ${lowerEmail('placement_user.email')}
              AND placement_grant.role IN ('contributor', 'manager')
          ))
        ))
        OR (${restrictedAgent ? 0 : 1} AND placement_user.kind = 'human'
          AND placement_project.workspace_id <> ${user.workspaceId}
          AND ${externalPostingAllowedSql(sql.ref('placement_project.workspace_id'))}
          AND placement_user.email_verified = 1 AND EXISTS (
            SELECT 1 FROM project_share_defaults placement_external_grant
            WHERE placement_external_grant.project_container_id = placement_project.id
              AND ${lowerEmail('placement_external_grant.email')} = ${lowerEmail('placement_user.email')}
              AND placement_external_grant.role IN ('contributor', 'manager')
          ))
      )
  )`
}

export function agentDestinationSql(
  user: { id: string; workspaceId: string },
  authority: Extract<CliAuthority, { kind: 'agent' }>,
  containerId: string | RawBuilder<unknown>,
): RawBuilder<boolean> {
  if (!authority.ordinaryBot) {
    return sql<boolean>`${containerId} = ${authority.projectId}
      AND ${projectPlacementSql(user, containerId, true)}`
  }
  return sql<boolean>`${user.workspaceId} = ${authority.workspaceId}
    AND EXISTS (
      SELECT 1 FROM cli_family_authorities scope_family
      JOIN users scope_user ON scope_user.id = scope_family.user_id
      WHERE scope_family.family_id = ${authority.familyId}
        AND scope_family.user_id = ${user.id}
        AND scope_family.workspace_id = ${authority.workspaceId}
        AND scope_user.workspace_id = scope_family.workspace_id
        AND scope_family.agent_profile_id = ${authority.agentProfileId}
        AND scope_family.preset = 'agent' AND scope_family.status = 'active'
        AND scope_family.bridge_authority_id IS NULL
        AND EXISTS (SELECT 1 FROM cli_refresh_credentials scope_credential
          WHERE scope_credential.family_id = scope_family.family_id
            AND scope_credential.revoked_at IS NULL AND scope_credential.expires_at > ${nowIso()})
        AND (
          (scope_user.kind = 'human' AND scope_family.project_id = ${containerId}
            AND ${containerId} = ${authority.projectId})
          OR (scope_user.kind = 'bot' AND scope_user.bot_stopped_at IS NULL
            AND NOT EXISTS (SELECT 1 FROM bridge_authorities scope_bridge WHERE scope_bridge.bot_user_id = scope_user.id)
            AND EXISTS (SELECT 1 FROM bot_destination_projects scope_destination
              WHERE scope_destination.family_id = scope_family.family_id
                AND scope_destination.project_id = ${containerId}))
        )
    ) AND ${projectPlacementSql(user, containerId, true)}`
}

export function uploadPlacementSql(
  user: { id: string; workspaceId: string },
  containerId: string | RawBuilder<unknown>,
  authority: CliAuthority | null = null,
): RawBuilder<boolean> {
  if (authority?.kind === 'publisher') {
    return sql<boolean>`${publisherAuthoritySql(user.id, authority)} AND EXISTS (SELECT 1 FROM artifact_containers placement_home
      WHERE placement_home.id = ${containerId} AND placement_home.kind = 'inbox'
        AND placement_home.workspace_id = ${authority.workspaceId}
        AND placement_home.owner_user_id = ${user.id})`
  }
  const agent = cliWriteAuthority(authority)
  if (agent === 'denied') return sql<boolean>`0 = 1`
  if (agent) return agentDestinationSql(user, agent, containerId)
  return sql<boolean>`EXISTS (SELECT 1 FROM users placement_human WHERE placement_human.id = ${user.id} AND placement_human.kind = 'human') AND (${projectPlacementSql(user, containerId)} OR EXISTS (
    SELECT 1 FROM artifact_containers placement_home JOIN users placement_owner
      ON placement_owner.id = placement_home.owner_user_id
    WHERE placement_home.id = ${containerId} AND placement_home.kind = 'inbox'
      AND placement_home.workspace_id = ${user.workspaceId}
      AND placement_home.owner_user_id = ${user.id} AND placement_owner.kind = 'human'
      AND NOT ${workspaceAccessRevokedSql(sql.ref('placement_home.workspace_id'), user.id)}
  ))`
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
