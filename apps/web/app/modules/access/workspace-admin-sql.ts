import { sql, type RawBuilder } from 'kysely'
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
