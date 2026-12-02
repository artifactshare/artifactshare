import { sql, type Kysely } from 'kysely'
import { lowerEmail } from '~/lib/grant-emails.server'
import type { SessionUser } from '~/lib/user'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import type { DB } from '~/types/db'
import { workspaceAccessRevokedSql } from './revocation'
import { projectActionAllowedSql } from './roles'

type AgentAuthority = Extract<CliAuthority, { kind: 'agent' }>

export function agentReadableShareableSql(
  viewerAlias: string,
  authority: AgentAuthority,
  shareableAlias = 'shareables',
) {
  const shareable = (column: string) => sql.ref(`${shareableAlias}.${column}`)
  const viewer = (column: string) => sql.ref(`${viewerAlias}.${column}`)
  if (authority.ordinaryBot && authority.projectScopedReads)
    return sql<boolean>`(
      ${viewer('id')} IS NOT NULL
      AND ${viewer('workspace_id')} = ${authority.workspaceId}
      AND +${shareable('workspace_id')} = ${authority.workspaceId}
      AND ${shareable('visibility')} IN ('workspace', 'project')
      AND EXISTS (
        SELECT 1 FROM artifact_containers agent_ac
        WHERE agent_ac.id = ${shareable('container_id')}
          AND agent_ac.kind = 'project'
          AND agent_ac.archived_at IS NULL
          AND ${projectActionAllowedSql('agent_ac', { row: viewerAlias }, 'project.view', { explicitBotRoles: true })}
      )
    )`
  return sql<boolean>`(
    ${viewer('id')} IS NOT NULL
    AND ${viewer('workspace_id')} = ${authority.workspaceId}
    AND +${shareable('workspace_id')} = ${authority.workspaceId}
    AND NOT ${workspaceAccessRevokedSql(authority.workspaceId, viewer('id'))}
    AND EXISTS (
      SELECT 1 FROM artifact_containers agent_ac
      WHERE agent_ac.id = ${shareable('container_id')}
        AND agent_ac.kind = 'project'
        AND agent_ac.archived_at IS NULL
        AND (
          ${shareable('visibility')} = 'workspace'
          OR (
            ${shareable('visibility')} = 'project'
            AND (
              agent_ac.base_visibility = 'workspace'
              OR (
                ${viewer('email_verified')} = 1
                AND EXISTS (
                  SELECT 1 FROM project_share_defaults agent_psd
                  WHERE agent_psd.project_container_id = agent_ac.id
                    AND ${lowerEmail('agent_psd.email')} = ${lowerEmail(
                      `${viewerAlias}.email`,
                    )}
                )
              )
            )
          )
        )
    )
  )`
}

export type AgentReadAuthorization = {
  kind: 'agent-read'
  artifactId: string
  viewerUserId: string
  viewerWorkspaceId: string
}

export type AgentReadAuthorizationResult =
  | { kind: 'authorized'; authorization: AgentReadAuthorization }
  | { kind: 'missing-viewer' }
  | { kind: 'denied' }

export async function authorizeAgentArtifactRead(
  db: Kysely<DB>,
  user: SessionUser,
  authority: AgentAuthority,
  artifactId: string,
): Promise<AgentReadAuthorizationResult> {
  const row = await db
    .selectFrom('users as access_viewer')
    .leftJoin('shareables', (join) =>
      join.on(sql<boolean>`${sql.ref('shareables.id')} = ${artifactId}`),
    )
    .select([
      'access_viewer.id as viewer_user_id',
      'access_viewer.workspace_id as viewer_workspace_id',
      sql<number>`CASE WHEN ${agentReadableShareableSql(
        'access_viewer',
        authority,
      )} THEN 1 ELSE 0 END`.as('allowed'),
    ])
    .where('access_viewer.id', '=', user.id)
    .executeTakeFirst()
  if (!row) return { kind: 'missing-viewer' }
  if (row.allowed !== 1) return { kind: 'denied' }
  return {
    kind: 'authorized',
    authorization: {
      kind: 'agent-read',
      artifactId,
      viewerUserId: row.viewer_user_id,
      viewerWorkspaceId: row.viewer_workspace_id,
    },
  }
}
