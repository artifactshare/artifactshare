import type { Kysely } from 'kysely'
import { nowIso } from '~/lib/datetime'
import {
  canUseLinkSharing,
  isValidUtcIso,
  normalizeWorkspaceLinkPolicy,
  type WorkspaceLinkPolicy,
} from '~/lib/link-sharing-policy'
import type { DB } from '~/types/db'

export type LinkAccessResult =
  | {
      kind: 'allowed'
      policy: WorkspaceLinkPolicy
      linkExpiresAt: string | null
    }
  | { kind: 'not-found' }
  | { kind: 'plan-required' }
  | { kind: 'disabled' }
  | { kind: 'expired' }
  | { kind: 'suspended'; reason: string | null; expired: boolean }

export async function checkAnonymousLinkAccess(
  db: Kysely<DB>,
  shareableId: string,
  now: string = nowIso(),
): Promise<LinkAccessResult> {
  const row = await db
    .selectFrom('shareables')
    .innerJoin('workspaces', 'workspaces.id', 'shareables.workspace_id')
    .select([
      'shareables.visibility',
      'shareables.link_expires_at',
      'shareables.link_suspended_at',
      'shareables.link_suspended_reason',
      'workspaces.id',
      'workspaces.plan',
      'workspaces.link_sharing_enabled',
      'workspaces.external_posting_enabled',
      'workspaces.link_expiry_default_days',
      'workspaces.link_expiry_max_days',
    ])
    .where('shareables.id', '=', shareableId)
    .executeTakeFirst()
  if (!row) return { kind: 'not-found' }

  const policy = normalizeWorkspaceLinkPolicy(row)
  if (row.visibility !== 'link') return { kind: 'disabled' }
  if (!canUseLinkSharing(policy)) return { kind: 'disabled' }
  const linkExpiresAt = row.link_expires_at ?? null
  const expired =
    linkExpiresAt !== null &&
    (!isValidUtcIso(linkExpiresAt) ||
      !isValidUtcIso(now) ||
      Date.parse(linkExpiresAt) <= Date.parse(now))
  if (row.link_suspended_at)
    return {
      kind: 'suspended',
      reason: row.link_suspended_reason ?? null,
      expired,
    }
  if (expired) return { kind: 'expired' }
  return { kind: 'allowed', policy, linkExpiresAt }
}
