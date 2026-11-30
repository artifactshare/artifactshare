import { sql, type Kysely, type RawBuilder } from 'kysely'
import type { DB } from '~/types/db'
import type { SessionUser } from '~/lib/user'
import { lowerEmail } from '~/lib/grant-emails.server'
import { planInTierSql } from '~/lib/plan-tier-sql.server'
import { PAID_TIERS } from '~/lib/plan-tier'
import { nowIso } from '~/lib/datetime'
import {
  type CliAuthority,
  cliWriteAuthority,
} from '~/lib/cli-authority-policy'
import { workspaceAccessRevokedSql } from './facts'
import { publisherAuthoritySql } from './publisher'
import { activeWorkspaceAdminSql } from './workspace-admin'

export function externalPostingAllowedSql(
  workspaceId: string | RawBuilder<unknown>,
): RawBuilder<boolean> {
  return sql<boolean>`EXISTS (SELECT 1 FROM workspaces posting_workspace
    WHERE posting_workspace.id = ${workspaceId}
      AND ${planInTierSql('posting_workspace.plan', PAID_TIERS)}
      AND posting_workspace.external_posting_enabled = 1)`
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
            OR (${planInTierSql('placement_workspace.plan', ['team'])} AND ${activeWorkspaceAdminSql(
              {
                workspaceId: sql.ref('placement_project.workspace_id'),
                userId: sql.ref('placement_user.id'),
                teamPlanOnly: false,
              },
            )})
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

type AgentAuthority = Extract<CliAuthority, { kind: 'agent' }>

export async function isAgentPublishableDestination(
  db: Kysely<DB>,
  user: Pick<SessionUser, 'id' | 'workspaceId' | 'email'>,
  authority: AgentAuthority,
  containerId: string | null,
) {
  if (user.workspaceId !== authority.workspaceId) return false
  if (!containerId) return false
  const row = await db
    .selectFrom('artifact_containers as c')
    .select('c.id')
    .where('c.id', '=', containerId)
    .where(agentDestinationSql(user, authority, containerId))
    .executeTakeFirst()
  return Boolean(row)
}
