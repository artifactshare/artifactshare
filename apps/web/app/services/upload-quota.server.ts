import { workspaceStorageQuotaSql } from '~/lib/billing-plan.server'
import { type Compilable, type Kysely, sql } from 'kysely'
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

const CONTRIBUTOR_RESERVATION_TTL_MS = 60 * 60 * 1000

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

export type ContributorSlot = {
  workspaceId: string
  userId: string
  reservationId: string | null
}

export type ContributorSlotReservation =
  | { kind: 'ok'; slot: ContributorSlot }
  | { kind: 'workspace-access-revoked' }
  | { kind: 'over-limit' }
  | { kind: 'workspace-missing' }

// The humans who hold a contributor slot: members who have contributed, and
// anyone with a live reservation. Counting reservations directly keeps the
// gate on the reservation insert alone, with no member row written first.
function slotHoldersSql(workspaceId: string, now: string) {
  return sql`
    SELECT user_id FROM workspace_members
    WHERE workspace_id = ${workspaceId}
      AND status != 'removed'
      AND first_contributed_at IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM users
        WHERE users.id = workspace_members.user_id AND users.kind = 'human'
      )
    UNION
    SELECT user_id FROM contributor_slot_reservations reservation
    WHERE reservation.workspace_id = ${workspaceId}
      AND reservation.expires_at > ${now}
      AND NOT EXISTS (
        SELECT 1 FROM workspace_members
        WHERE workspace_members.workspace_id = reservation.workspace_id
          AND workspace_members.user_id = reservation.user_id
          AND workspace_members.status = 'removed'
      )
      AND EXISTS (
        SELECT 1 FROM users
        WHERE users.id = reservation.user_id AND users.kind = 'human'
      )`
}

export async function reserveContributorSlot(
  db: Kysely<DB>,
  {
    workspaceId,
    userId,
    now,
    limit,
    externalPosting = false,
  }: {
    workspaceId: string
    userId: string
    now: string
    limit: number
    externalPosting?: boolean
  },
): Promise<ContributorSlotReservation> {
  const unreserved = {
    kind: 'ok',
    slot: { workspaceId, userId, reservationId: null },
  } as const
  const [, uploader, workspaceAccessRevoked] = await Promise.all([
    db
      .deleteFrom('contributor_slot_reservations')
      .where('workspace_id', '=', workspaceId)
      .where('expires_at', '<=', now)
      .execute(),
    db
      .selectFrom('users')
      .select('kind')
      .where('id', '=', userId)
      .executeTakeFirst(),
    isWorkspaceAccessRevoked(db, workspaceId, userId),
  ])
  if (workspaceAccessRevoked) {
    if (!externalPosting || uploader?.kind !== 'human') {
      return { kind: 'workspace-access-revoked' }
    }
    const workspace = await db
      .selectFrom('workspaces')
      .select('id')
      .where('id', '=', workspaceId)
      .executeTakeFirst()
    return workspace ? unreserved : { kind: 'workspace-missing' }
  }
  if (uploader?.kind === 'bot') return unreserved

  const holders = slotHoldersSql(workspaceId, now)
  const reservationId = nanoid()
  const expiresAt = new Date(
    new Date(now).getTime() + CONTRIBUTOR_RESERVATION_TTL_MS,
  ).toISOString()
  await sql`
    INSERT INTO contributor_slot_reservations (
      id, workspace_id, user_id, expires_at, created_at
    )
    SELECT ${reservationId}, ${workspaceId}, ${userId}, ${expiresAt}, ${now}
    WHERE EXISTS (SELECT 1 FROM workspaces WHERE id = ${workspaceId})
      AND NOT EXISTS (
        SELECT 1 FROM workspace_members
        WHERE workspace_id = ${workspaceId}
          AND user_id = ${userId}
          AND status = 'removed'
      )
      AND (
        ${userId} IN (${holders})
        OR (SELECT COUNT(*) FROM (${holders})) < ${limit}
      )
  `.execute(db)
  const reserved = await db
    .selectFrom('contributor_slot_reservations')
    .select('id')
    .where('id', '=', reservationId)
    .executeTakeFirst()
  if (reserved) {
    await sql`
      INSERT INTO workspace_members (
        workspace_id, user_id, role, status, created_at, updated_at
      )
      VALUES (${workspaceId}, ${userId}, 'member', 'active', ${now}, ${now})
      ON CONFLICT(workspace_id, user_id) DO UPDATE SET updated_at = ${now}
        WHERE workspace_members.status != 'removed'
    `.execute(db)
    return { kind: 'ok', slot: { workspaceId, userId, reservationId } }
  }

  if (await isWorkspaceAccessRevoked(db, workspaceId, userId)) {
    return { kind: 'workspace-access-revoked' }
  }
  const exists = await db
    .selectFrom('workspaces')
    .select('id')
    .where('id', '=', workspaceId)
    .executeTakeFirst()
  return exists ? { kind: 'over-limit' } : { kind: 'workspace-missing' }
}

export function finalizeContributorSlotQueries(
  db: Kysely<DB>,
  slot: ContributorSlot,
  now: string,
): Compilable<unknown>[] {
  const recordContribution = sql`
    INSERT INTO workspace_members (
      workspace_id, user_id, role, status,
      first_contributed_at, last_contributed_at, created_at, updated_at
    )
    SELECT ${slot.workspaceId}, ${slot.userId}, 'member', 'active',
      ${now}, ${now}, ${now}, ${now}
    WHERE EXISTS (
      SELECT 1 FROM users WHERE users.id = ${slot.userId} AND users.kind = 'human'
    )
    ON CONFLICT(workspace_id, user_id) DO UPDATE SET
      first_contributed_at = COALESCE(first_contributed_at, ${now}),
      last_contributed_at = ${now},
      updated_at = ${now}
      WHERE workspace_members.status != 'removed'
  `
  const queries: Compilable<unknown>[] = [
    {
      compile: () => recordContribution.compile(db),
      execute: () => recordContribution.execute(db),
    } as Compilable<unknown>,
  ]
  if (slot.reservationId !== null)
    queries.push(
      db
        .deleteFrom('contributor_slot_reservations')
        .where('id', '=', slot.reservationId),
    )
  return queries
}

export async function releaseContributorSlot(
  db: Kysely<DB>,
  slot: ContributorSlot,
): Promise<void> {
  if (slot.reservationId === null) return
  await db
    .deleteFrom('contributor_slot_reservations')
    .where('id', '=', slot.reservationId)
    .execute()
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
