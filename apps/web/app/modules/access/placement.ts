import { sql, type Kysely, type RawBuilder } from 'kysely'
import type { DB } from '~/types/db'
import type { SessionUser } from '~/lib/user'
import { nowIso } from '~/lib/datetime'
import {
  type CliAuthority,
  cliWriteAuthority,
} from '~/lib/cli-authority-policy'
import { workspaceAccessRevokedSql } from './revocation'
import { publisherAuthoritySql } from './publisher'
import { projectActionAllowedSql } from './roles'

export function projectPlacementSql(
  user: { id: string; workspaceId: string },
  projectId: string | RawBuilder<unknown>,
  restrictedAgent = false,
  explicitBotRoles = false,
): RawBuilder<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM artifact_containers placement_project
    JOIN users placement_user ON placement_user.id = ${user.id}
    WHERE placement_project.id = ${projectId}
      AND placement_project.kind = 'project'
      AND placement_project.archived_at IS NULL
      AND placement_project.workspace_id = ${user.workspaceId}
      AND ${projectActionAllowedSql(
        'placement_project',
        { row: 'placement_user' },
        'project.post',
        {
          creatorAndAdmin: restrictedAgent
            ? sql<boolean>`0 = 1`
            : sql<boolean>`placement_user.kind = 'human'`,
          explicitBotRoles,
        },
      )}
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
    ) AND ${projectPlacementSql(user, containerId, true, Boolean(authority.projectScopedReads))}`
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
