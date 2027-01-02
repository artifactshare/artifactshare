import { sql, type Kysely } from 'kysely'
import { runD1Batch } from '~/lib/d1-batch.server'
import { PAID_TIERS } from '~/lib/plan-tier'
import { shareableWorkspaceInTierSql } from '~/modules/access'
import type { DB } from '~/types/db'

export type FileBackupMode = 'backup' | 'restore'

export interface FileBackupStores {
  db: Kysely<DB>
  bucket: R2Bucket
  backupBucket: R2Bucket
}

export interface FileCopyResult {
  copied: number
  skipped: number
  failedKeys: string[]
}

export interface FileSlice {
  after: string
  through?: string
}

export const FILE_COPY_BATCH = 100
const FILES_PER_SLICE = 2_500
const FILE_COPY_CONCURRENCY = 5
const EXPIRE_BATCH = 500
const STANDARD_STORAGE_SINCE = '2027-01-01T12:00:00.000Z'
const UNREFERENCED_RETENTION_MS = 30 * 24 * 60 * 60 * 1000

function liveKeys(db: Kysely<DB>) {
  return {
    entrypoints: db
      .selectFrom('versions')
      .select('versions.r2_key')
      .where('versions.status', '=', 'published'),
    bundleFiles: db
      .selectFrom('version_files')
      .innerJoin('versions', 'versions.id', 'version_files.version_id')
      .select('version_files.r2_key')
      .where('versions.status', '=', 'published'),
    meetings: db.selectFrom('meetings').select('meetings.r2_key'),
  }
}

function paidWorkspaceKeys(db: Kysely<DB>) {
  const { entrypoints, bundleFiles, meetings } = liveKeys(db)
  const paid = shareableWorkspaceInTierSql(
    sql.ref('versions.shareable_id'),
    PAID_TIERS,
  )
  return entrypoints
    .where(paid)
    .union(bundleFiles.where(paid))
    .union(
      meetings.where(
        shareableWorkspaceInTierSql(
          sql.ref('meetings.shareable_id'),
          PAID_TIERS,
        ),
      ),
    )
}

function keysIn(keys: string[]) {
  return sql<string>`(SELECT value FROM json_each(${JSON.stringify(keys)}))`
}

function backupKey(key: string): string {
  return `files/${key}`
}

export async function trackPaidFiles(db: Kysely<DB>, now: Date): Promise<void> {
  const wanted = paidWorkspaceKeys(db)
  await runD1Batch(
    db,
    db
      .insertInto('file_backups')
      .orIgnore()
      .columns(['r2_key'])
      .expression(wanted),
    db
      .updateTable('file_backups')
      .set({ unreferenced_since: null })
      .where('unreferenced_since', 'is not', null)
      .where('r2_key', 'in', wanted),
    db
      .updateTable('file_backups')
      .set({ unreferenced_since: now.toISOString() })
      .where('unreferenced_since', 'is', null)
      .where('r2_key', 'not in', wanted),
  )
}

export async function expireFileBackups(
  { db, backupBucket }: Pick<FileBackupStores, 'db' | 'backupBucket'>,
  now: Date,
): Promise<{ expired: number; done: boolean }> {
  const cutoff = new Date(
    now.getTime() - UNREFERENCED_RETENTION_MS,
  ).toISOString()
  const rows = await db
    .updateTable('file_backups')
    .set({ copied_at: null })
    .where('r2_key', 'in', (eb) =>
      eb
        .selectFrom('file_backups')
        .select('r2_key')
        .where('unreferenced_since', '<=', cutoff)
        .limit(EXPIRE_BATCH),
    )
    .returning('r2_key')
    .execute()
  const keys = rows.map((row) => row.r2_key)
  if (keys.length > 0) {
    await backupBucket.delete(keys.map(backupKey))
    await db
      .deleteFrom('file_backups')
      .where('r2_key', 'in', keysIn(keys))
      .where('unreferenced_since', '<=', cutoff)
      .execute()
  }
  return { expired: keys.length, done: keys.length < EXPIRE_BATCH }
}

function filesToCopy(db: Kysely<DB>, mode: FileBackupMode) {
  const files = db.selectFrom('file_backups').select('file_backups.r2_key')
  if (mode === 'backup') {
    return files
      .where((eb) =>
        eb.or([
          eb('file_backups.copied_at', 'is', null),
          eb('file_backups.copied_at', '<', STANDARD_STORAGE_SINCE),
        ]),
      )
      .where('file_backups.unreferenced_since', 'is', null)
  }
  const { entrypoints, bundleFiles, meetings } = liveKeys(db)
  return files
    .where('file_backups.copied_at', 'is not', null)
    .where((eb) =>
      eb.or([
        eb.exists(
          entrypoints.where(
            sql<boolean>`versions.r2_key = file_backups.r2_key`,
          ),
        ),
        eb.exists(
          bundleFiles.where(
            sql<boolean>`version_files.r2_key = file_backups.r2_key`,
          ),
        ),
        eb.exists(
          meetings.where(sql<boolean>`meetings.r2_key = file_backups.r2_key`),
        ),
      ]),
    )
}

export async function sliceFilesToCopy(
  db: Kysely<DB>,
  mode: FileBackupMode,
): Promise<FileSlice[]> {
  const rows = await db
    .selectFrom(
      filesToCopy(db, mode)
        .select([
          sql<number>`row_number() OVER (ORDER BY file_backups.r2_key)`.as(
            'position',
          ),
          sql<number>`count(*) OVER ()`.as('total'),
        ])
        .as('files'),
    )
    .select('r2_key')
    .where(sql<boolean>`position % ${sql.lit(FILES_PER_SLICE)} = 0`)
    .whereRef('position', '<', 'total')
    .orderBy('position')
    .execute()
  const ends = rows.map((row) => row.r2_key)
  return ['', ...ends].map((after, index) => ({ after, through: ends[index] }))
}

export async function listFilesToCopy(
  db: Kysely<DB>,
  mode: FileBackupMode,
  { after, through }: FileSlice,
): Promise<string[]> {
  const rows = await filesToCopy(db, mode)
    .where('file_backups.r2_key', '>', after)
    .$if(through !== undefined, (qb) =>
      qb.where('file_backups.r2_key', '<=', through!),
    )
    .orderBy('file_backups.r2_key')
    .limit(FILE_COPY_BATCH)
    .execute()
  return rows.map((row) => row.r2_key)
}

export async function copyFiles(
  stores: FileBackupStores,
  mode: FileBackupMode,
  keys: string[],
  now: Date,
): Promise<FileCopyResult> {
  const copied: string[] = []
  let skipped = 0
  const failedKeys: string[] = []
  const copy = mode === 'backup' ? backUpFile : restoreFile
  const queue = keys.values()
  await Promise.all(
    Array.from({ length: FILE_COPY_CONCURRENCY }, async () => {
      for (const key of queue) {
        try {
          // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each worker copies one file at a time; the workers run in parallel.
          if (await copy(stores, key)) copied.push(key)
          else skipped += 1
        } catch (error) {
          failedKeys.push(key)
          console.error('file_backup_copy_failed', {
            mode,
            key,
            error: error instanceof Error ? error.message : String(error),
          })
        }
      }
    }),
  )
  if (mode === 'backup' && copied.length > 0) {
    await stores.db
      .updateTable('file_backups')
      .set({ copied_at: now.toISOString() })
      .where('r2_key', 'in', keysIn(copied))
      .execute()
  }
  return { copied: copied.length, skipped, failedKeys }
}

async function backUpFile(
  { bucket, backupBucket }: FileBackupStores,
  key: string,
): Promise<boolean> {
  const source = await bucket.get(key)
  if (!source) return false
  return await writeCopy(source, backupBucket, backupKey(key), {
    storageClass: 'Standard',
  })
}

async function restoreFile(
  { bucket, backupBucket }: FileBackupStores,
  key: string,
): Promise<boolean> {
  if (await bucket.head(key)) return false
  const source = await backupBucket.get(backupKey(key))
  if (!source) throw new Error('backup object is missing')
  return await writeCopy(source, bucket, key, {
    onlyIf: new Headers({ 'If-None-Match': '*' }),
  })
}

async function writeCopy(
  source: R2ObjectBody,
  bucket: R2Bucket,
  key: string,
  options: Pick<R2PutOptions, 'storageClass' | 'onlyIf'>,
): Promise<boolean> {
  const written = await bucket.put(key, source.body, {
    ...options,
    httpMetadata: source.httpMetadata,
    md5: source.checksums.md5,
  })
  return written !== null
}
