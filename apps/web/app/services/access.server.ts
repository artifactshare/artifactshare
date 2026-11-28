import type { Kysely } from 'kysely'
import { ARTIFACT_UPLOAD_LIMITS } from '~/lib/product-contracts'
import type { DB } from '~/types/db'
import { planInTierSql } from '~/lib/plan-tier-sql.server'

export const MAX_CONTENT_BYTES = ARTIFACT_UPLOAD_LIMITS.totalBytes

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

export function grantMatchEmail(viewer: {
  email: string
  emailVerified: boolean
}): string | null {
  return viewer.emailVerified ? viewer.email.toLowerCase() : null
}
