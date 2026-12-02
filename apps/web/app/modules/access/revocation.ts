import { sql } from 'kysely'

type AccessSqlValue = string | ReturnType<typeof sql.ref>

function accessSqlValue(value: AccessSqlValue) {
  return typeof value === 'string' ? sql`${value}` : value
}

/** SQL equivalent of isWorkspaceAccessRevoked for correlated predicates. */
export function workspaceAccessRevokedSql(
  workspaceId: AccessSqlValue,
  userId: AccessSqlValue,
) {
  const workspace = accessSqlValue(workspaceId)
  const user = accessSqlValue(userId)
  return sql<boolean>`(
    EXISTS (
      SELECT 1
      FROM users access_revoked_user
      WHERE access_revoked_user.id = ${user}
        AND (
          (
            access_revoked_user.kind = 'bot'
            AND access_revoked_user.bot_stopped_at IS NOT NULL
          )
          OR EXISTS (
            SELECT 1
            FROM workspace_members access_revoked_member
            WHERE access_revoked_member.workspace_id = ${workspace}
              AND access_revoked_member.user_id = access_revoked_user.id
              AND access_revoked_member.status = 'removed'
          )
        )
    )
  )`
}
