import { workspaceStorageQuotaSql } from '~/lib/billing-plan.server'
import { type Kysely, sql } from 'kysely'
import type { DB } from '~/types/db'
import { MAX_CONTENT_BYTES } from './access.server'
import {
  detectArtifactTypeForUpload,
  hasPdfMagic,
  hasMp4Signature,
  detectArtifactType,
} from '~/lib/artifact-type'
import { validateBundlePath } from '../../workers/lib/path-validator'
import { normalizeBundlePath } from '~/lib/static-site-bundle-paths'
import { extractTitleFromBytes } from '~/lib/extract-title'
import { computeFileSha256 } from '~/lib/sha256'
import { nanoid } from 'nanoid'
import type { ArtifactKind } from '~/lib/shareable-types'
import { artifactContentType, artifactR2Key } from './storage.server'
import { isWorkspaceAccessRevoked } from '~/modules/access'
import {
  allowsStorageOverage,
  ACTIVE_SUBSCRIPTION_STATUSES,
} from '~/lib/billing-plan.server'
import { planInTierSql } from '~/lib/plan-tier-sql.server'
import { PAID_TIERS } from '~/lib/plan-tier'

const CONTRIBUTOR_PENDING_GRACE_MS = 60 * 60 * 1000

export async function prepareUpload(
  db: Kysely<DB>,
  workspaceId: string,
  shareableId: string,
  file: File,
  logicalFile: { name: string; type: string } = file,
  fixedNow?: string,
) {
  if (file.size > MAX_CONTENT_BYTES) return { kind: 'too-large' } as const

  const nameType = detectArtifactTypeForUpload(
    logicalFile.type,
    logicalFile.name,
  )
  if (!nameType) return { kind: 'unsupported-type' } as const
  const pathValidation = validateBundlePath(logicalFile.name)
  const entrypointPath = normalizeBundlePath(logicalFile.name)
  if (pathValidation.kind === 'blocked' || entrypointPath === '/') {
    return { kind: 'invalid-path' } as const
  }

  const workspaceRow = await db
    .selectFrom('workspaces')
    .select([
      'storage_used_bytes',
      workspaceStorageQuotaSql('workspaces').as('storage_quota_bytes'),
      'plan',
      'stripe_subscription_status',
    ])
    .where('id', '=', workspaceId)
    .executeTakeFirst()
  if (
    workspaceRow &&
    shouldEnforceStorageQuotaPreCheck(
      workspaceRow.plan,
      workspaceRow.stripe_subscription_status,
    ) &&
    !storageWriteFits(
      workspaceRow.storage_used_bytes,
      workspaceRow.storage_quota_bytes,
      file.size,
    )
  ) {
    return { kind: 'quota-exceeded' } as const
  }

  const buffer = await file.arrayBuffer()
  const signatureMismatch =
    (nameType === 'pdf' && !hasPdfMagic(new Uint8Array(buffer))) ||
    (nameType === 'video' && !hasMp4Signature(new Uint8Array(buffer)))
  const renderType = signatureMismatch
    ? detectArtifactType(logicalFile.type, logicalFile.name)
    : nameType
  if (!renderType) return { kind: 'unsupported-type' } as const
  const derivedTitle =
    renderType === 'pdf' || renderType === 'video'
      ? null
      : extractTitleFromBytes(buffer, renderType, {
          shareableId,
          fileName: logicalFile.name,
        })
  const sha256 = await computeFileSha256(buffer)
  const versionId = nanoid(16)
  const now = fixedNow ?? new Date().toISOString()
  const artifactKind: ArtifactKind =
    renderType === 'md'
      ? 'markdown_page'
      : renderType === 'pdf'
        ? 'pdf'
        : renderType === 'video'
          ? 'video'
          : 'html_page'
  return {
    kind: 'ok' as const,
    versionId,
    now,
    body: buffer,
    sha256,
    sizeBytes: file.size,
    contentType: artifactContentType(renderType),
    artifactKind,
    entrypointPath,
    r2Key: artifactR2Key({ shareableId, versionId, renderType }),
    derivedTitle,
  }
}

export async function reserveContributorSlot(
  db: Kysely<DB>,
  workspaceId: string,
  userId: string,
  now: string,
  limit: number,
  externalPosting = false,
): Promise<
  'ok' | 'workspace-access-revoked' | 'over-limit' | 'workspace-missing'
> {
  const [, uploader, workspaceAccessRevoked] = await Promise.all([
    cleanupStaleContributorReservations(db, workspaceId, now),
    db
      .selectFrom('users')
      .select('kind')
      .where('id', '=', userId)
      .executeTakeFirst(),
    isWorkspaceAccessRevoked(db, workspaceId, userId),
  ])
  if (workspaceAccessRevoked) {
    if (!externalPosting || uploader?.kind !== 'human') {
      return 'workspace-access-revoked'
    }
    const workspace = await db
      .selectFrom('workspaces')
      .select('id')
      .where('id', '=', workspaceId)
      .executeTakeFirst()
    return workspace ? 'ok' : 'workspace-missing'
  }
  if (uploader?.kind === 'bot') return 'ok'

  const contributorCountPredicate = sql`
    status != 'removed'
    AND (
      first_contributed_at IS NOT NULL
      OR pending_uploads > 0
    )
    AND EXISTS (
      SELECT 1 FROM users
      WHERE users.id = workspace_members.user_id
        AND users.kind = 'human'
    )`
  const contributorGuardrailGate = sql`
      AND (
        EXISTS (
          SELECT 1 FROM workspace_members
          WHERE workspace_id = ${workspaceId}
            AND user_id = ${userId}
            AND ${contributorCountPredicate}
        )
        OR (
          SELECT COUNT(*) FROM workspace_members
          WHERE workspace_id = ${workspaceId}
            AND ${contributorCountPredicate}
        ) < ${limit}
      )`

  const result = await sql`
    INSERT INTO workspace_members (
      workspace_id,
      user_id,
      role,
      status,
      first_contributed_at,
      last_contributed_at,
      pending_uploads,
      removed_at,
      removed_by,
      created_at,
      updated_at
    )
    SELECT
      ${workspaceId},
      ${userId},
      'member',
      'active',
      NULL,
      NULL,
      1,
      NULL,
      NULL,
      ${now},
      ${now}
    WHERE EXISTS (
      SELECT 1 FROM workspaces WHERE id = ${workspaceId}
    )
    AND NOT EXISTS (
      SELECT 1 FROM workspace_members
      WHERE workspace_id = ${workspaceId}
        AND user_id = ${userId}
        AND status = 'removed'
    )${contributorGuardrailGate}
    ON CONFLICT(workspace_id, user_id) DO UPDATE SET
      pending_uploads = pending_uploads + 1,
      updated_at = ${now}
      WHERE workspace_members.status != 'removed'
  `.execute(db)
  if (Number(result.numAffectedRows ?? 0n) === 1) {
    return 'ok'
  }

  if (await isWorkspaceAccessRevoked(db, workspaceId, userId)) {
    return 'workspace-access-revoked'
  }

  const exists = await db
    .selectFrom('workspaces')
    .select('id')
    .where('id', '=', workspaceId)
    .executeTakeFirst()
  return exists ? 'over-limit' : 'workspace-missing'
}

async function cleanupStaleContributorReservations(
  db: Kysely<DB>,
  workspaceId: string,
  now: string,
): Promise<void> {
  const cutoff = new Date(
    new Date(now).getTime() - CONTRIBUTOR_PENDING_GRACE_MS,
  ).toISOString()
  await db
    .updateTable('workspace_members')
    .set({ pending_uploads: 0, updated_at: now })
    .where('workspace_id', '=', workspaceId)
    .where('first_contributed_at', 'is', null)
    .where('pending_uploads', '>', 0)
    .where('updated_at', '<', cutoff)
    .execute()
}

export async function releaseContributorSlot(
  db: Kysely<DB>,
  workspaceId: string,
  userId: string,
  now: string,
): Promise<void> {
  await sql`
    UPDATE workspace_members
    SET pending_uploads = MAX(pending_uploads - 1, 0),
        updated_at = ${now}
    WHERE workspace_id = ${workspaceId}
      AND user_id = ${userId}
      AND EXISTS (
        SELECT 1 FROM users WHERE users.id = ${userId} AND users.kind = 'human'
      )
  `.execute(db)
}

function shouldEnforceStorageQuotaPreCheck(
  plan: string | null | undefined,
  subscriptionStatus: string,
): boolean {
  return !allowsStorageOverage(plan, subscriptionStatus)
}

/**
 * A write fits when the bytes already stored plus the new bytes stay within
 * the workspace quota. `reserveQuota` has to ask the same question inside the
 * UPDATE that reserves the bytes, so the SQL form lives here beside the
 * TypeScript one: the two spellings of this one rule stay together, instead of
 * a `>` in the pre-check and a `<=` in the statement drifting apart.
 */
function storageWriteFits(
  storageUsedBytes: number,
  storageQuotaBytes: number,
  sizeBytes: number,
): boolean {
  return storageUsedBytes + sizeBytes <= storageQuotaBytes
}

function storageWriteFitsSql(sizeBytes: number) {
  return sql<boolean>`storage_used_bytes + ${sizeBytes} <= ${workspaceStorageQuotaSql('workspaces')}`
}

export async function reserveQuota(
  db: Kysely<DB>,
  workspaceId: string,
  sizeBytes: number,
  now: string,
): Promise<'ok' | 'over-quota' | 'workspace-missing'> {
  const activeStatuses = sql.join(
    ACTIVE_SUBSCRIPTION_STATUSES.map((status) => sql`${status}`),
  )
  const result = await sql`
    UPDATE workspaces
    SET storage_used_bytes = storage_used_bytes + ${sizeBytes},
        storage_updated_at = ${now}
    WHERE id = ${workspaceId}
      AND (
        (${planInTierSql('plan', PAID_TIERS)} AND stripe_subscription_status IN (${activeStatuses}))
        OR ${storageWriteFitsSql(sizeBytes)}
      )
  `.execute(db)
  if (Number(result.numAffectedRows ?? 0n) === 1) return 'ok'

  const exists = await db
    .selectFrom('workspaces')
    .select('id')
    .where('id', '=', workspaceId)
    .executeTakeFirst()
  return exists ? 'over-quota' : 'workspace-missing'
}

export async function releaseQuota(
  db: Kysely<DB>,
  workspaceId: string,
  sizeBytes: number,
  now: string,
): Promise<void> {
  await sql`
    UPDATE workspaces
    SET storage_used_bytes = MAX(storage_used_bytes - ${sizeBytes}, 0),
        storage_updated_at = ${now}
    WHERE id = ${workspaceId}
  `.execute(db)
}
