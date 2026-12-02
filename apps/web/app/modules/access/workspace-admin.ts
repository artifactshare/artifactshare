import { sql, type Kysely, type RawBuilder } from 'kysely'
import type { DB } from '~/types/db'

type SqlOperand = string | RawBuilder<unknown>

export function activeWorkspaceAdminSql(input: {
  workspaceId: SqlOperand
  userId: SqlOperand
}): RawBuilder<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM workspace_members ws_admin_member
    WHERE ws_admin_member.workspace_id = ${input.workspaceId}
      AND ws_admin_member.user_id = ${input.userId}
      AND ws_admin_member.status = 'active'
      AND ws_admin_member.role IN ('owner', 'admin')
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

export async function isHomeWorkspaceAdmin(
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
