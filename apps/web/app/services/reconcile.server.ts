import { pruneSearchUsage } from './search/search-quota.server'
import { pruneSearchLogs } from './search/search-logs.server'
import { type Kysely, sql } from 'kysely'
import type Stripe from 'stripe'
import type { DB } from '~/types/db'
import {
  createMonthlyOverageCharges,
  snapshotDailyStorageUsage,
} from './billing/billing-usage.server'
import { deleteArtifacts, listArtifacts } from './storage.server'
import { pruneRetainedEventsQuery } from './events.server'
import {
  cleanupExpiredDeceptionSignals,
  SECURITY_AUDIT_CLEANUP_BATCH_SIZE,
} from './security/security-audit.server'
import { reconcileWorkspaceMigrationWaits } from '~/modules/membership'
import { warnWorkerLog } from '~/lib/worker-log-contract'

export type ReconciliationOptions = {
  stripe?: Stripe
  overageProductId?: string
}

const QUOTA_GRACE_MS = 60 * 60 * 1000
const R2_GRACE_MS = 24 * 60 * 60 * 1000
const TOP_DIFFS_LIMIT = 10

interface QuotaDiff {
  workspace_id: string
  recorded: number
  actual: number
}

export interface QuotaReconcileResult {
  duration_ms: number
  workspaces_checked: number
  diffs_found: number
  bytes_over_corrected: number
  bytes_under_corrected: number
  race_skipped: number
  top_diffs: QuotaDiff[]
}

export interface R2ReconcileResult {
  duration_ms: number
  r2_scanned: number
  d1_versions: number
  orphans_deleted: number
  orphans_skipped_grace: number
}

export interface R2ReferenceCheckResult {
  duration_ms: number
  r2_scanned: number
  d1_objects: number
  missing_objects: number
  missing_keys: string[]
}

export async function reconcileQuota(
  db: Kysely<DB>,
  now: Date,
): Promise<QuotaReconcileResult> {
  const start = Date.now()
  const graceCutoffIso = new Date(now.getTime() - QUOTA_GRACE_MS).toISOString()

  const result = await sql<{
    id: string
    recorded: number
    actual: number
  }>`
    SELECT
      w.id,
      w.storage_used_bytes AS recorded,
      COALESCE(a.actual, 0) AS actual
    FROM workspaces w
    LEFT JOIN (
      SELECT workspace_id, SUM(size_bytes) AS actual FROM (
        SELECT DISTINCT s.workspace_id, f.r2_key, f.size_bytes
        FROM version_files f JOIN versions v ON v.id = f.version_id
        JOIN shareables s ON s.id = v.shareable_id
        WHERE v.status = 'published'
        UNION ALL
        SELECT s.workspace_id, v.r2_key, v.size_bytes
        FROM versions v JOIN shareables s ON s.id = v.shareable_id
        WHERE v.status = 'published' AND v.artifact_kind != 'static_site'
      ) GROUP BY workspace_id
    ) a ON a.workspace_id = w.id
    WHERE w.storage_updated_at < ${graceCutoffIso}
  `.execute(db)

  const rows = result.rows
  const diffs: QuotaDiff[] = []
  let bytesOverCorrected = 0
  let bytesUnderCorrected = 0
  let raceSkipped = 0

  for (const row of rows) {
    if (row.recorded !== row.actual) {
      diffs.push({
        workspace_id: row.id,
        recorded: row.recorded,
        actual: row.actual,
      })
      // Optimistic concurrency: only apply the correction if the row is
      // exactly as we read it. reserveQuota / releaseQuota / deleteShareable
      // running between SELECT and UPDATE would bump storage_updated_at (now within
      // grace) or storage_used_bytes; either way our pre-image WHERE bails
      // and we skip the row. Next cron handles the now-fresh state.
      const updateResult = await db
        .updateTable('workspaces')
        .set({ storage_used_bytes: row.actual })
        .where('id', '=', row.id)
        .where('storage_updated_at', '<', graceCutoffIso)
        .where('storage_used_bytes', '=', row.recorded)
        .executeTakeFirst()
      const updatedRows = Number(updateResult.numUpdatedRows ?? 0n)
      if (updatedRows === 0) {
        raceSkipped++
        continue
      }
      const delta = row.recorded - row.actual
      if (delta > 0) bytesOverCorrected += delta
      else bytesUnderCorrected += -delta
    }
  }

  diffs.sort(
    (a, b) => Math.abs(b.recorded - b.actual) - Math.abs(a.recorded - a.actual),
  )

  return {
    duration_ms: Date.now() - start,
    workspaces_checked: rows.length,
    diffs_found: diffs.length,
    bytes_over_corrected: bytesOverCorrected,
    bytes_under_corrected: bytesUnderCorrected,
    race_skipped: raceSkipped,
    top_diffs: diffs.slice(0, TOP_DIFFS_LIMIT),
  }
}

export async function reconcileR2Orphans(
  db: Kysely<DB>,
  bucket: R2Bucket,
  now: Date,
): Promise<R2ReconcileResult> {
  const start = Date.now()
  const graceCutoff = new Date(now.getTime() - R2_GRACE_MS)

  const [versionRows, versionFileRows, meetingRows] = await Promise.all([
    db
      .selectFrom('versions')
      .select('r2_key')
      .where('status', 'not in', ['failed', 'blocked'])
      .execute(),
    db
      .selectFrom('version_files')
      .innerJoin('versions', 'versions.id', 'version_files.version_id')
      .select('version_files.r2_key')
      .where('versions.status', 'not in', ['failed', 'blocked'])
      .execute(),
    db
      .selectFrom('meetings')
      .select('r2_key')
      .where('r2_key', 'is not', null)
      .$narrowType<{ r2_key: string }>()
      .execute(),
  ])
  const usedKeys = new Set<string>([
    ...versionRows.map((r) => r.r2_key),
    ...versionFileRows.map((r) => r.r2_key),
    ...meetingRows.map((r) => r.r2_key),
  ])

  const orphans: string[] = []
  let scanned = 0
  let skippedGrace = 0
  const staticSiteKeyPattern =
    /^[A-Za-z0-9_-]{21}\/[0-9a-z]{10}\/[A-Za-z0-9_-]{16}\/.+/
  let cursor: string | null = null
  do {
    const page = await listArtifacts(bucket, cursor ?? undefined)
    scanned += page.objects.length
    for (const obj of page.objects) {
      const artifactOwned =
        obj.key.startsWith('artifacts/') ||
        obj.key.startsWith('meetings/') ||
        staticSiteKeyPattern.test(obj.key)
      if (!artifactOwned || usedKeys.has(obj.key)) continue
      if (obj.uploaded > graceCutoff) {
        skippedGrace++
        continue
      }
      orphans.push(obj.key)
    }
    cursor = page.cursor
  } while (cursor)

  if (orphans.length > 0) {
    await deleteArtifacts(bucket, orphans)
  }

  return {
    duration_ms: Date.now() - start,
    r2_scanned: scanned,
    d1_versions: versionRows.length,
    orphans_deleted: orphans.length,
    orphans_skipped_grace: skippedGrace,
  }
}

export async function verifyR2References(
  db: Kysely<DB>,
  bucket: R2Bucket,
): Promise<R2ReferenceCheckResult> {
  const start = Date.now()
  const [versionRows, versionFileRows, meetingRows] = await Promise.all([
    db
      .selectFrom('versions')
      .select('r2_key')
      .where('status', '=', 'published')
      .execute(),
    db
      .selectFrom('version_files')
      .innerJoin('versions', 'versions.id', 'version_files.version_id')
      .select('version_files.r2_key')
      .where('versions.status', '=', 'published')
      .execute(),
    db
      .selectFrom('meetings')
      .select('r2_key')
      .where('r2_key', 'is not', null)
      .$narrowType<{ r2_key: string }>()
      .execute(),
  ])
  const keys = [
    ...new Set([
      ...versionRows.map((row) => row.r2_key),
      ...versionFileRows.map((row) => row.r2_key),
      ...meetingRows.map((row) => row.r2_key),
    ]),
  ]
  const existingKeys = new Set<string>()
  let cursor: string | null = null
  let scanned = 0
  do {
    const page = await listArtifacts(bucket, cursor ?? undefined)
    scanned += page.objects.length
    for (const obj of page.objects) {
      existingKeys.add(obj.key)
    }
    cursor = page.cursor
  } while (cursor)

  const missingCandidates: string[] = []
  for (const key of keys) {
    if (!existingKeys.has(key)) missingCandidates.push(key)
  }
  const missingKeys = await findPersistingR2ReferenceKeys(db, missingCandidates)

  const result = {
    duration_ms: Date.now() - start,
    r2_scanned: scanned,
    d1_objects: keys.length,
    missing_objects: missingKeys.length,
    missing_keys: missingKeys.slice(0, TOP_DIFFS_LIMIT),
  }
  if (missingKeys.length > 0) {
    throw new R2ReferenceMissingError(result)
  }
  return result
}

async function findPersistingR2ReferenceKeys(
  db: Kysely<DB>,
  keys: string[],
): Promise<string[]> {
  if (keys.length === 0) return []

  const persisted = new Set<string>()
  for (let index = 0; index < keys.length; index += 100) {
    const chunk = keys.slice(index, index + 100)
    const [versionRows, versionFileRows, meetingRows] = await Promise.all([
      db
        .selectFrom('versions')
        .select('r2_key')
        .where('r2_key', 'in', chunk)
        .where('status', '=', 'published')
        .execute(),
      db
        .selectFrom('version_files')
        .innerJoin('versions', 'versions.id', 'version_files.version_id')
        .select('version_files.r2_key')
        .where('version_files.r2_key', 'in', chunk)
        .where('versions.status', '=', 'published')
        .execute(),
      db
        .selectFrom('meetings')
        .select('r2_key')
        .where('r2_key', 'in', chunk)
        .$narrowType<{ r2_key: string }>()
        .execute(),
    ])
    for (const row of versionRows) persisted.add(row.r2_key)
    for (const row of versionFileRows) persisted.add(row.r2_key)
    for (const row of meetingRows) persisted.add(row.r2_key)
  }
  return keys.filter((key) => persisted.has(key))
}

export async function runReconciliation(
  db: Kysely<DB>,
  bucket: R2Bucket,
  now: Date,
  options?: ReconciliationOptions,
): Promise<void> {
  const totalStart = Date.now()
  console.log(
    JSON.stringify({ event: 'reconcile_start', at: now.toISOString() }),
  )

  // Capture each job's failure independently — we want the R2 sweep to run
  // even if quota failed, and vice versa, so log per-job. Then re-throw at the
  // end so ctx.waitUntil sees a rejection and Cloudflare records the cron run
  // as failed (otherwise dashboard shows "success" while reconcile_error logs
  // are buried in Workers Logs).
  const errors: unknown[] = []

  try {
    let deleted = 0
    for (;;) {
      const pruneResult = await pruneRetainedEventsQuery(db, {
        now,
        limit: 1000,
      }).executeTakeFirst()
      const batch = Number(pruneResult?.numDeletedRows ?? 0)
      deleted += batch
      if (batch < 1000) break
    }
    console.log(
      JSON.stringify({
        event: 'reconcile_retained_events_prune_done',
        deleted,
      }),
    )
  } catch (err) {
    console.log(JSON.stringify(formatError('retained_events_prune', err)))
    errors.push(err)
  }

  try {
    const quota = await reconcileQuota(db, now)
    console.log(JSON.stringify({ event: 'reconcile_quota_done', ...quota }))
  } catch (err) {
    console.log(JSON.stringify(formatError('quota', err)))
    errors.push(err)
  }

  try {
    const dailyUsage = await snapshotDailyStorageUsage(db, now)
    console.log(
      JSON.stringify({ event: 'reconcile_daily_usage_done', ...dailyUsage }),
    )
    if (dailyUsage.workspaces_failed > 0) {
      errors.push(
        new Error(
          `daily_usage: ${dailyUsage.workspaces_failed} workspace snapshot(s) failed`,
        ),
      )
    }
  } catch (err) {
    console.log(JSON.stringify(formatError('daily_usage', err)))
    errors.push(err)
  }

  try {
    const migrationWaits = await reconcileWorkspaceMigrationWaits(db, now)
    console.log(
      JSON.stringify({
        event: 'reconcile_workspace_migration_waits_done',
        active: migrationWaits.active,
        newly_detected: migrationWaits.newlyDetected,
        resolved: migrationWaits.resolved,
        skipped: migrationWaits.skipped,
      }),
    )
    for (const notification of migrationWaits.notifications) {
      warnWorkerLog('artifactshare_workspace_migration_wait', notification)
    }
  } catch (err) {
    console.log(JSON.stringify(formatError('workspace_migration_waits', err)))
    errors.push(err)
  }

  if (!options?.stripe || !options.overageProductId) {
    console.log(
      JSON.stringify({
        event: 'reconcile_billing_overage_skipped',
        reason: 'stripe_unconfigured',
      }),
    )
  } else {
    try {
      const billingOverage = await createMonthlyOverageCharges(
        db,
        options.stripe,
        options.overageProductId,
        now,
      )
      console.log(
        JSON.stringify({
          event: 'reconcile_billing_overage_done',
          ...billingOverage,
        }),
      )
      if (billingOverage.workspaces_failed > 0) {
        errors.push(
          new Error(
            `billing_overage: ${billingOverage.workspaces_failed} workspace charge(s) failed`,
          ),
        )
      }
    } catch (err) {
      console.log(JSON.stringify(formatError('billing_overage', err)))
      errors.push(err)
    }
  }

  try {
    const r2 = await reconcileR2Orphans(db, bucket, now)
    console.log(JSON.stringify({ event: 'reconcile_r2_done', ...r2 }))
  } catch (err) {
    console.log(JSON.stringify(formatError('r2', err)))
    errors.push(err)
  }

  try {
    const r2References = await verifyR2References(db, bucket)
    console.log(
      JSON.stringify({
        event: 'reconcile_r2_references_done',
        ...r2References,
      }),
    )
  } catch (err) {
    console.log(JSON.stringify(formatError('r2_references', err)))
    errors.push(err)
  }

  try {
    let deleted = 0
    for (;;) {
      const batch = await cleanupExpiredDeceptionSignals(db, now)
      deleted += batch
      if (batch < SECURITY_AUDIT_CLEANUP_BATCH_SIZE) break
    }
    console.log(
      JSON.stringify({
        event: 'reconcile_security_deception_cleanup_done',
        deleted,
      }),
    )
  } catch {
    console.error('reconcile_security_deception_cleanup_failed')
    errors.push(new Error('security deception cleanup failed'))
  }

  const searchCutoff = new Date(now.getTime() - 90 * 86400000).toISOString()
  try {
    for (;;) {
      if ((await pruneSearchUsage(db, searchCutoff, now.toISOString())) < 500)
        break
    }
  } catch {
    console.error('reconcile_search_usage_cleanup_failed')
    errors.push(new Error('search usage cleanup failed'))
  }

  try {
    for (;;) {
      if ((await pruneSearchLogs(db, searchCutoff)) < 500) break
    }
  } catch {
    console.error('reconcile_search_logs_cleanup_failed')
    errors.push(new Error('search logs cleanup failed'))
  }

  console.log(
    JSON.stringify({
      event: 'reconcile_done',
      total_duration_ms: Date.now() - totalStart,
      failed_jobs: errors.length,
    }),
  )

  if (errors.length > 0) {
    throw new AggregateError(errors, 'reconciliation failed')
  }
}

class R2ReferenceMissingError extends Error {
  constructor(readonly result: R2ReferenceCheckResult) {
    super(
      `R2 reference check failed: ${result.missing_objects} missing object(s)`,
    )
  }
}

function formatError(
  job:
    | 'quota'
    | 'security_audit_cleanup'
    | 'daily_usage'
    | 'billing_overage'
    | 'r2'
    | 'r2_references'
    | 'retained_events_prune'
    | 'workspace_migration_waits',
  err: unknown,
) {
  const e = err instanceof Error ? err : new Error(String(err))
  const event = {
    event: 'reconcile_error',
    job,
    err: e.message,
    stack: e.stack?.split('\n').slice(0, 3).join('\n'),
  }
  if (e instanceof R2ReferenceMissingError) {
    return {
      ...event,
      d1_objects: e.result.d1_objects,
      missing_objects: e.result.missing_objects,
      missing_keys: e.result.missing_keys,
    }
  }
  return event
}
