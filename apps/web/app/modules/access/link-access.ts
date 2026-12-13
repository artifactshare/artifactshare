import type { Kysely } from 'kysely'
import { nowIso } from '~/lib/datetime'
import {
  normalizeWorkspaceLinkPolicy,
  type WorkspaceLinkPolicy,
} from '~/lib/link-sharing-policy'
import type { DB } from '~/types/db'
import { activeLinkExpiry } from './facts'

export type LinkAccessResult =
  | {
      kind: 'allowed'
      policy: WorkspaceLinkPolicy
      linkExpiresAt: string | null
    }
  | { kind: 'not-found' }
  | { kind: 'disabled' }
  | { kind: 'expired' }
  | {
      kind: 'suspended'
      reason: string | null
      expired: boolean
      suspendedAt: string
    }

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
      'workspaces.link_expiry_default_days',
      'workspaces.link_expiry_max_days',
      activeLinkExpiry(now).as('link_active'),
    ])
    .where('shareables.id', '=', shareableId)
    .executeTakeFirst()
  if (!row) return { kind: 'not-found' }

  const policy = normalizeWorkspaceLinkPolicy(row)
  if (row.visibility !== 'link') return { kind: 'disabled' }
  if (!policy.linkSharingEnabled) return { kind: 'disabled' }
  const linkExpiresAt = row.link_expires_at ?? null
  const expired = !row.link_active
  if (row.link_suspended_at)
    return {
      kind: 'suspended',
      reason: row.link_suspended_reason ?? null,
      expired,
      suspendedAt: row.link_suspended_at,
    }
  if (expired) return { kind: 'expired' }
  return { kind: 'allowed', policy, linkExpiresAt }
}
