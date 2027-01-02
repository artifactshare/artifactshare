import type { Kysely } from 'kysely'
import { AUDIT_LOG_ACTIONS } from '~/lib/audit-log'
import type { DB } from '~/types/db'

const BUSINESS_ONLY_TYPES = [
  'auth.sign_in',
  'auth.sign_in_failed',
  'auth.sign_out',
  ...AUDIT_LOG_ACTIONS.log,
] as const

export async function deleteBusinessAuditRows(
  db: Kysely<DB>,
  workspaceId: string,
  upTo: string,
): Promise<void> {
  await db
    .deleteFrom('activities')
    .where('workspace_id', '=', workspaceId)
    .where('subject_type', 'is not', null)
    .where('created_at', '<=', upTo)
    .where('type', 'in', BUSINESS_ONLY_TYPES)
    .execute()
}
