import { sql, type Kysely, type RawBuilder } from 'kysely'
import type { DB } from '~/types/db'
import { planInTierSql } from '~/lib/plan-tier-sql.server'

type SqlOperand = string | RawBuilder<unknown>

export function activeWorkspaceAdminSql(input: {
  workspaceId: SqlOperand
  userId: SqlOperand
  teamPlanOnly: boolean
}): RawBuilder<boolean> {
  const teamJoin = input.teamPlanOnly
    ? sql`JOIN workspaces ws_admin_workspace ON ws_admin_workspace.id = ws_admin_member.workspace_id`
    : sql``
  const teamFilter = input.teamPlanOnly
    ? sql`AND ${planInTierSql('ws_admin_workspace.plan', ['team'])}`
    : sql``
  return sql<boolean>`EXISTS (
    SELECT 1 FROM workspace_members ws_admin_member
    ${teamJoin}
    WHERE ws_admin_member.workspace_id = ${input.workspaceId}
      AND ws_admin_member.user_id = ${input.userId}
      AND ws_admin_member.status = 'active'
      AND ws_admin_member.role IN ('owner', 'admin')
      ${teamFilter}
  )`
}

export function workspaceAdminQuery(
  db: Kysely<DB>,
  userId: string,
  workspaceId: string,
) {
  return db
    .selectFrom('workspace_members')
    .select('user_id')
    .where('workspace_id', '=', workspaceId)
    .where('user_id', '=', userId)
    .where('role', 'in', ['owner', 'admin'])
    .where('status', '=', 'active')
}

export async function isWorkspaceAdminOnAnyPlan(
  db: Kysely<DB>,
  user: { id: string; workspaceId: string },
  workspaceId: string,
): Promise<boolean> {
  if (user.workspaceId !== workspaceId) return false
  const row = await workspaceAdminQuery(
    db,
    user.id,
    workspaceId,
  ).executeTakeFirst()
  return Boolean(row)
}

export async function isTeamWorkspaceAdmin(
  db: Kysely<DB>,
  user: { id: string; workspaceId: string },
  workspaceId: string,
): Promise<boolean> {
  if (user.workspaceId !== workspaceId) return false
  const row = await workspaceAdminQuery(db, user.id, workspaceId)
    .innerJoin('workspaces', 'workspaces.id', 'workspace_members.workspace_id')
    .where(planInTierSql('workspaces.plan', ['team']))
    .executeTakeFirst()
  return Boolean(row)
}
