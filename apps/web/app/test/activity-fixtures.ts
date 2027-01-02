import type { Kysely } from 'kysely'
import type { DB } from '~/types/db'

const AUDIT_CHANGE_TYPES = [
  'artifact.delete.personal',
  'artifact.move',
  'link.expiry.change',
  'member.add',
  'project.audience.change',
  'project.member.add',
  'project.member.remove',
  'project.member.role_change',
  'share.grant',
  'share.revoke',
] as const satisfies ReadonlyArray<DB['activities']['type']>

/**
 * Activities other than the changes every workspace logs for its audit log,
 * which seeding members, grants, and projects also writes. Those are covered
 * by app/services/audit/audit-recording.server.test.ts.
 */
export function writtenActivities(db: Kysely<DB>) {
  return db
    .selectFrom('activities')
    .where('activities.type', 'not in', AUDIT_CHANGE_TYPES)
}

export const WRITTEN_ACTIVITY_SQL = `type NOT IN (${AUDIT_CHANGE_TYPES.map((type) => `'${type}'`).join(', ')})`
