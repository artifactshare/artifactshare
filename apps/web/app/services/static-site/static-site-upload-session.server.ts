import { skillFolderSha256 } from '@artifactshare/contract'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import {
  SKILL_UPLOAD_LIMITS,
  STATIC_SITE_UPLOAD_LIMITS,
} from '~/lib/product-contracts'
import {
  type CliAuthority,
  cliWriteAuthority,
} from '~/lib/cli-authority-policy'
import { type Compilable, type Kysely, sql } from 'kysely'
import {
  notifyArtifactVersionChanged,
  generateUniqueShareableId,
  batchMutationCount,
} from '../shareable/shareables.server'
import {
  hasConstraintConflictMessage,
  normalizeGrantEmails,
  containsBotGrantEmail,
  deleteUnconsumedLinkPublicationAttemptQuery,
  deleteLinkPublicationAttemptQuery,
  type LinkSharingWriteFailure,
  resolveLinkSharingWrite,
  linkPublicationAttemptValues,
  isLinkPublicationError,
  buildLinkPublishRateLimitFailure,
} from '~/modules/sharing'
import type { DB } from '~/types/db'
import { isSqliteConstraintError } from '~/lib/d1-errors.server'
import { nanoid } from 'nanoid'
import { type Visibility, visibilityForContainer } from '~/lib/shareable-types'
import {
  isWorkspaceAccessRevoked,
  uploadPlacementSql,
  findWritableShareable,
  writableShareableSql,
  publisherAuthoritySql,
  type ActorChannel,
} from '~/modules/access'
import {
  resolveUploadContainer,
  placementAssertionQueries,
} from '~/modules/organize'
import { nowIso } from '~/lib/datetime'
import {
  normalizeBundlePath,
  validatePreparedStaticSitePath,
  staticSiteR2Prefix,
  isIgnoredStaticSiteUploadPath,
  staticSiteMimeType,
  staticSiteEntrypointKind,
} from '~/lib/static-site-bundle-paths'
import { validateBundlePath } from '../../../workers/lib/path-validator'
import { computeFileSha256 } from '~/lib/sha256'
import { extractTitleFromBytes } from '~/lib/extract-title'
import { putArtifact, deleteArtifactsByPrefix } from '../storage.server'
import { env } from 'cloudflare:workers'
import { MAX_GRANT_EMAILS } from '~/lib/grant-emails'
import {
  reserveContributorSlot,
  reserveQuota,
  releaseContributorSlot,
  finalizeContributorSlotQueries,
  releaseQuota,
} from '../upload/upload-quota.server'
import { chunkArray } from '~/lib/chunk-array'
import {
  artifactCreatedEventQuery,
  versionPublishedEventQuery,
} from '../events.server'
import { slackNotificationEnqueueQuery } from '../slack/slack-notifications.server'
import {
  runD1Batch,
  runD1BatchWithResults,
  batchRows,
} from '~/lib/d1-batch.server'
import { scheduleWorkspaceSearch } from '../search-index/schedule.server'
import { pruneVersionsAfterPublish } from '../version-retention.server'
import {
  allowsStorageOverage,
  workspaceStorageQuotaSql,
  type BillingPlan,
} from '~/lib/billing-plan.server'
import {
  SKILL_ENTRYPOINT,
  skillFileMimeType,
  type SkillVersionManifest,
} from '../skill/skill-manifest.server'

const MAX_STATIC_SITE_FILES = STATIC_SITE_UPLOAD_LIMITS.files

const MAX_STATIC_SITE_FILE_BYTES = STATIC_SITE_UPLOAD_LIMITS.fileBytes

const MAX_STATIC_SITE_TOTAL_BYTES = STATIC_SITE_UPLOAD_LIMITS.totalBytes

const VERSION_FILE_INSERT_CHUNK_SIZE = 8

const CONTRIBUTOR_GUARDRAIL_LIMIT = 10_000

type UploadOptions = {
  authority?: CliAuthority | null
  skill?: SkillVersionManifest
  agentProfileId?: string | null
  contributorGuardrailLimit?: number
  linkExpiresAt?: string | null
  slackNotify?: boolean
  auditQuery?: (input: {
    workspaceId: string
    shareableId: string
    createdAt: string
  }) => Compilable<unknown>
}

type NewUploadAccounting = {
  workspaceId: string
  contributorGuardrailLimit: number
}

type BackgroundTaskOptions = {
  baseVersionId?: string
  restoreVersionId?: string
  skill?: SkillVersionManifest
  deletePaths?: string[]
  label?: string
  waitUntil?: (promise: Promise<unknown>) => void
  authority?: CliAuthority | null
  expectedCurrentVersionId?: string
  agentProfileId?: string | null
}

async function scheduleArtifactVersionChanged(
  shareableId: string,
  currentVersionId: string,
  options?: BackgroundTaskOptions,
): Promise<void> {
  const promise = notifyArtifactVersionChanged(shareableId, currentVersionId)
  if (options?.waitUntil) {
    options.waitUntil(promise)
    return
  }
  await promise
}

function hasArtifactKeyConflictMessage(err: unknown): boolean {
  return hasConstraintConflictMessage(
    err,
    /UNIQUE constraint failed: artifact_keys\./i,
  )
}

// The message check covers local SQLite wording; the re-query covers D1
// wrappers that reformat constraint errors (same fallback strategy as
// didShareableIdAppearAfterBatchFailure).
async function didArtifactKeyConflict(
  db: Kysely<DB>,
  err: unknown,
  key: { ownerUserId: string; containerId: string; stableKey: string | null },
): Promise<boolean> {
  if (key.stableKey === null) return false
  if (hasArtifactKeyConflictMessage(err)) return true
  if (!isSqliteConstraintError(err)) return false
  try {
    const row = await db
      .selectFrom('artifact_keys')
      .select('id')
      .where('owner_user_id', '=', key.ownerUserId)
      .where('container_id', '=', key.containerId)
      .where('stable_key', '=', key.stableKey)
      .executeTakeFirst()
    return row !== undefined
  } catch {
    return false
  }
}

function artifactKeyInsertQuery(
  db: Kysely<DB>,
  args: {
    workspaceId: string
    ownerUserId: string
    containerId: string
    stableKey: string
    shareableId: string
    now: string
  },
) {
  return db.insertInto('artifact_keys').values({
    id: nanoid(16),
    workspace_id: args.workspaceId,
    owner_user_id: args.ownerUserId,
    container_id: args.containerId,
    stable_key: args.stableKey,
    shareable_id: args.shareableId,
    created_at: args.now,
    updated_at: args.now,
  })
}

function artifactKeyTouchQuery(
  db: Kysely<DB>,
  keyId: string,
  now: string,
  versionId: string,
) {
  return db
    .updateTable('artifact_keys')
    .set({ updated_at: now })
    .where('id', '=', keyId)
    .where(
      sql<boolean>`EXISTS (SELECT 1 FROM versions WHERE id = ${versionId})`,
    )
}

function hasShareableIdPrimaryKeyConflictMessage(err: unknown): boolean {
  return hasConstraintConflictMessage(
    err,
    /(?:UNIQUE|PRIMARY KEY) constraint failed: shareables\.id/i,
  )
}

async function didShareableIdAppearAfterBatchFailure(
  db: Kysely<DB>,
  shareableId: string,
): Promise<boolean> {
  try {
    const row = await db
      .selectFrom('shareables')
      .select('id')
      .where('id', '=', shareableId)
      .executeTakeFirst()
    return row !== undefined
  } catch {
    return false
  }
}

export type UploadStaticSiteBundleResult =
  | { kind: 'validation-failed' }
  | {
      kind: 'ok'
      id: string
      versionId: string
      visibility: Visibility
      linkExpiresAt: string | null
      slackNotificationSuppressed?: true
    }
  | { kind: 'too-many-files'; limit: number }
  | { kind: 'too-large'; limitBytes: number }
  | { kind: 'file-too-large'; path: string; limitBytes: number }
  | { kind: 'missing-entrypoint' }
  | { kind: 'invalid-path'; path: string; reason: string }
  | { kind: 'path-too-long'; path: string; limitChars: number }
  | { kind: 'path-too-deep'; path: string; limitDepth: number }
  | { kind: 'duplicate-path'; path: string }
  | { kind: 'unsupported-type'; path: string }
  | { kind: 'workspace-access-revoked' }
  | { kind: 'contributor-limit-exceeded' }
  | { kind: 'quota-exceeded' }
  | { kind: 'storage-failed' }
  | { kind: 'workspace-missing' }
  | { kind: 'workspace-unavailable' }
  | { kind: 'invalid-container' }
  | { kind: 'too-many-grants'; limit: number }
  | { kind: 'bot-artifact-grant-unsupported' }
  | { kind: 'id-exhausted' }
  | { kind: 'key-conflict' }
  | LinkSharingWriteFailure

export type UpdateStaticSiteBundleResult =
  | { kind: 'validation-failed' }
  | { kind: 'ok'; id: string; versionId: string; number: number }
  | { kind: 'not-found' }
  | { kind: 'invalid-container' }
  | { kind: 'version-conflict'; currentVersionId: string | null }
  | { kind: 'too-many-files'; limit: number }
  | { kind: 'too-large'; limitBytes: number }
  | { kind: 'file-too-large'; path: string; limitBytes: number }
  | { kind: 'missing-entrypoint' }
  | { kind: 'invalid-path'; path: string; reason: string }
  | { kind: 'path-too-long'; path: string; limitChars: number }
  | { kind: 'path-too-deep'; path: string; limitDepth: number }
  | { kind: 'duplicate-path'; path: string }
  | { kind: 'unsupported-type'; path: string }
  | { kind: 'quota-exceeded' }
  | { kind: 'storage-failed' }
  | { kind: 'workspace-missing' }

export type StaticSiteBundleUploadSessionResult =
  | { kind: 'ok'; session: StaticSiteBundleCreateSession }
  | { kind: 'workspace-access-revoked' }
  | { kind: 'storage-failed' }
  | { kind: 'workspace-missing' }
  | { kind: 'invalid-container' }
  | { kind: 'id-exhausted' }

export type StaticSiteBundleVersionUploadSessionResult =
  | { kind: 'validation-failed' }
  | { kind: 'version-conflict'; currentVersionId: string | null }
  | { kind: 'ok'; session: StaticSiteBundleVersionSession }
  | { kind: 'not-found' }
  | { kind: 'copy-forbidden' }
  | { kind: 'workspace-access-revoked' }
  | { kind: 'storage-failed' }
  | { kind: 'workspace-missing' }
  | { kind: 'invalid-container' }

type UploadDestination = {
  containerId: string
  containerKind: 'inbox' | 'project'
  workspaceId: string
}

function missingWorkspace(workspaceId: string): { kind: 'workspace-missing' } {
  console.error('upload_session_workspace_missing', {
    workspace_id: workspaceId,
  })
  return { kind: 'workspace-missing' }
}

export async function beginStaticSiteBundleUploadSession(
  db: Kysely<DB>,
  user: {
    id: string
    email?: string | null
    emailVerified: boolean
    workspaceId: string
    hd?: string | null
  },
  containerId: string | null,
  stableKey: string | null,
  options: UploadOptions & { createdVia: ActorChannel['via'] | null },
): Promise<StaticSiteBundleUploadSessionResult> {
  if (
    containerId === null &&
    (await isWorkspaceAccessRevoked(db, user.workspaceId, user.id))
  )
    return { kind: 'workspace-access-revoked' }
  if (
    options?.authority?.kind === 'publisher' &&
    (containerId !== null ||
      stableKey !== null ||
      user.workspaceId !== options.authority.workspaceId)
  )
    return { kind: 'invalid-container' }
  const destination = await resolveUploadContainer(
    db,
    user,
    containerId,
    nowIso(),
  )
  if (destination.kind !== 'ok') return destination
  const accounting: NewUploadAccounting = {
    workspaceId: destination.workspaceId,
    contributorGuardrailLimit:
      options?.contributorGuardrailLimit ?? CONTRIBUTOR_GUARDRAIL_LIMIT,
  }

  if (
    user.workspaceId === accounting.workspaceId &&
    (await isWorkspaceAccessRevoked(db, accounting.workspaceId, user.id))
  ) {
    return { kind: 'workspace-access-revoked' }
  }

  const workspaceRow = await db
    .selectFrom('workspaces')
    .select([
      'storage_used_bytes',
      workspaceStorageQuotaSql('workspaces').as('storage_quota_bytes'),
      'plan',
      'stripe_subscription_status',
    ])
    .where('id', '=', accounting.workspaceId)
    .executeTakeFirst()
  if (!workspaceRow) return missingWorkspace(accounting.workspaceId)

  const generated = await generateUniqueShareableId(db)
  if (generated.kind !== 'ok') return generated
  const copiedFiles =
    options?.skill?.source === 'copy'
      ? (await versionFiles(db, options.skill.copiedFrom.versionId)).map(
          (file) => ({ ...file, id: nanoid(16) }),
        )
      : []
  return {
    kind: 'ok',
    session: new StaticSiteBundleUploadSession<CreateTarget>(
      db,
      user,
      generated.id,
      quotaRemainingBytesForSession(
        workspaceRow.plan,
        workspaceRow.stripe_subscription_status,
        workspaceRow.storage_used_bytes,
        workspaceRow.storage_quota_bytes,
      ),
      {
        kind: 'create',
        createdVia: options.createdVia,
        authority: options?.authority ?? null,
        destination,
        stableKey,
        agentProfileId: options?.agentProfileId ?? null,
        copiedFiles,
        ...(options?.skill ? { skill: options.skill } : {}),
      },
      accounting,
      options?.slackNotify ?? true,
    ),
  }
}

export async function beginStaticSiteBundleVersionUploadSession(
  db: Kysely<DB>,
  user: {
    id: string
    email?: string | null
    emailVerified?: boolean
    workspaceId: string
    hd?: string | null
  },
  shareableId: string,
  touchArtifactKeyId: string | null = null,
  options?: BackgroundTaskOptions,
): Promise<StaticSiteBundleVersionUploadSessionResult> {
  const shareable = await findWritableShareable(
    db,
    user,
    shareableId,
    options?.authority ?? null,
    'version',
  )
  if (!shareable) return { kind: 'not-found' }
  const publisher =
    options?.authority?.kind === 'publisher' ? options.authority : null
  if (
    publisher &&
    !options?.baseVersionId &&
    !options?.expectedCurrentVersionId
  )
    return { kind: 'validation-failed' }
  const agentAuthority = publisher
    ? null
    : cliWriteAuthority(options?.authority)
  if (agentAuthority === 'denied') return { kind: 'not-found' }
  if (shareable.artifact_kind !== (options?.skill ? 'skill' : 'static_site')) {
    return {
      kind:
        options?.baseVersionId !== undefined ||
        options?.deletePaths !== undefined
          ? 'validation-failed'
          : 'copy-forbidden',
    }
  }
  if (shareable.workspace_id !== user.workspaceId) {
    return { kind: 'invalid-container' }
  }
  const accounting = {
    workspaceId: shareable.workspace_id,
    contributorGuardrailLimit: CONTRIBUTOR_GUARDRAIL_LIMIT,
  }
  if (
    shareable.owner_user_id === user.id &&
    shareable.workspace_id === user.workspaceId &&
    (await isWorkspaceAccessRevoked(db, accounting.workspaceId, user.id))
  ) {
    return { kind: 'workspace-access-revoked' }
  }

  const restoring = options?.restoreVersionId !== undefined
  const baseVersionId =
    options?.baseVersionId ?? options?.restoreVersionId ?? null
  const deletePaths = new Set<string>()
  if (baseVersionId !== null && !baseVersionId.trim())
    return { kind: 'validation-failed' }
  if (
    (restoring &&
      (options.baseVersionId !== undefined ||
        options.deletePaths !== undefined ||
        options.expectedCurrentVersionId !== undefined)) ||
    (options?.deletePaths && !baseVersionId) ||
    (baseVersionId &&
      options?.expectedCurrentVersionId !== undefined &&
      options.expectedCurrentVersionId !== baseVersionId) ||
    (options?.deletePaths?.length ?? 0) > MAX_STATIC_SITE_FILES * 20
  )
    return { kind: 'validation-failed' }
  for (const raw of options?.deletePaths ?? []) {
    const path = normalizeBundlePath(raw)
    if (
      !raw ||
      validateBundlePath(raw).kind === 'blocked' ||
      validatePreparedStaticSitePath(path, new Set())
    )
      return { kind: 'validation-failed' }
    deletePaths.add(path)
  }
  let baseFiles: UploadedStaticSiteFile[] = []
  if (baseVersionId) {
    const base = await db
      .selectFrom('versions')
      .select('id')
      .where('id', '=', baseVersionId)
      .where('shareable_id', '=', shareableId)
      .where('status', '=', 'published')
      .where('artifact_kind', '=', 'static_site')
      .executeTakeFirst()
    if (
      !base ||
      (!restoring && baseVersionId !== shareable.current_version_id)
    ) {
      return {
        kind: 'version-conflict',
        currentVersionId: shareable.current_version_id,
      }
    }
    baseFiles = await versionFiles(db, baseVersionId)
  }

  const workspaceRow = await db
    .selectFrom('workspaces')
    .select([
      'storage_used_bytes',
      workspaceStorageQuotaSql('workspaces').as('storage_quota_bytes'),
      'plan',
      'stripe_subscription_status',
    ])
    .where('id', '=', accounting.workspaceId)
    .executeTakeFirst()
  if (!workspaceRow) return missingWorkspace(accounting.workspaceId)

  return {
    kind: 'ok',
    session: new StaticSiteBundleUploadSession<VersionTarget>(
      db,
      user,
      shareableId,
      quotaRemainingBytesForSession(
        workspaceRow.plan,
        workspaceRow.stripe_subscription_status,
        workspaceRow.storage_used_bytes,
        workspaceRow.storage_quota_bytes,
      ),
      {
        kind: 'version',
        baseVersionId,
        baseFiles,
        deletePaths,
        label: options?.label ?? null,
        touchArtifactKeyId,
        expectedCurrentVersionId: restoring
          ? shareable.current_version_id
          : (baseVersionId ??
            options?.expectedCurrentVersionId ??
            (agentAuthority !== null || shareable.owner_user_id !== user.id
              ? shareable.current_version_id
              : null)),
        preserveArtifactIdentity: publisher !== null,
        authority: options?.authority ?? null,
        agentProfileId: options?.agentProfileId ?? null,
        ...(options?.skill ? { skill: options.skill } : {}),
      },
      accounting,
      true,
      options,
    ),
  }
}

async function versionFiles(
  db: Kysely<DB>,
  versionId: string,
): Promise<UploadedStaticSiteFile[]> {
  return (
    await db
      .selectFrom('version_files')
      .selectAll()
      .where('version_id', '=', versionId)
      .execute()
  ).map((file) => ({
    id: file.id,
    path: file.path,
    r2Key: file.r2_key,
    mimeType: file.mime_type,
    sizeBytes: file.size_bytes,
    sha256: file.sha256,
    derivedTitle: null,
  }))
}

type UploadedStaticSiteFile = {
  id: string
  path: string
  r2Key: string
  mimeType: string
  sizeBytes: number
  sha256: string
  derivedTitle: string | null
}

type StaticSiteAddFileResult =
  | { kind: 'validation-failed' }
  | { kind: 'ok' }
  | { kind: 'too-many-files'; limit: number }
  | { kind: 'too-large'; limitBytes: number }
  | { kind: 'file-too-large'; path: string; limitBytes: number }
  | { kind: 'invalid-path'; path: string; reason: string }
  | { kind: 'path-too-long'; path: string; limitChars: number }
  | { kind: 'path-too-deep'; path: string; limitDepth: number }
  | { kind: 'duplicate-path'; path: string }
  | { kind: 'unsupported-type'; path: string }
  | { kind: 'quota-exceeded' }
  | { kind: 'storage-failed' }

type CreateTarget = {
  kind: 'create'
  createdVia: ActorChannel['via'] | null
  authority: CliAuthority | null
  destination: UploadDestination
  stableKey: string | null
  agentProfileId: string | null
  copiedFiles: UploadedStaticSiteFile[]
  skill?: SkillVersionManifest
}

type VersionTarget = {
  kind: 'version'
  baseVersionId: string | null
  baseFiles: UploadedStaticSiteFile[]
  deletePaths: ReadonlySet<string>
  label: string | null
  touchArtifactKeyId: string | null
  expectedCurrentVersionId: string | null
  preserveArtifactIdentity: boolean
  authority: CliAuthority | null
  agentProfileId: string | null
  skill?: SkillVersionManifest
}

type StaticSiteBundleUploadTarget = CreateTarget | VersionTarget

type StoredFile =
  | { kind: 'ok'; uploaded: UploadedStaticSiteFile }
  | { kind: 'storage-failed' }

export type StaticSiteBundleCreateSession =
  StaticSiteBundleUploadSession<CreateTarget>
export type StaticSiteBundleVersionSession =
  StaticSiteBundleUploadSession<VersionTarget>

export class StaticSiteBundleUploadSession<
  Target extends StaticSiteBundleUploadTarget = StaticSiteBundleUploadTarget,
> {
  readonly shareableId: string
  readonly versionId = nanoid(16)
  readonly now = nowIso()
  readonly r2Prefix: string
  readonly files: UploadedStaticSiteFile[] = []
  #seenPathsLower = new Set<string>()
  #totalSizeBytes = 0
  #uploading = 0
  #closed = false
  #skillFolderSha256: string | null = null

  constructor(
    private readonly db: Kysely<DB>,
    private readonly user: {
      id: string
      email?: string | null
      emailVerified?: boolean
      workspaceId: string
      hd?: string | null
    },
    shareableId: string,
    private readonly quotaRemainingBytes: number,
    private readonly target: Target,
    private readonly accounting: NewUploadAccounting,
    private slackNotify = true,
    private readonly notificationOptions: BackgroundTaskOptions = {},
  ) {
    this.shareableId = shareableId
    this.r2Prefix = staticSiteR2Prefix(
      accounting.workspaceId,
      shareableId,
      this.versionId,
    )
    if (target.kind === 'create') this.files.push(...target.copiedFiles)
  }

  get fileCount(): number {
    return this.files.length
  }

  get skillFolderSha256(): string | null {
    return this.#skillFolderSha256
  }

  get #shareableKind(): 'static_site' | 'skill' {
    return this.target.skill ? 'skill' : 'static_site'
  }

  get #maxFiles(): number {
    return this.target.skill ? SKILL_UPLOAD_LIMITS.files : MAX_STATIC_SITE_FILES
  }

  setSlackNotify(value: boolean): void {
    this.slackNotify = value
  }

  async addFile(file: File): Promise<StaticSiteAddFileResult> {
    this.#assertOpen()

    const rawPath = file.name
    if (isIgnoredStaticSiteUploadPath(rawPath)) return { kind: 'ok' }

    if (this.files.length + this.#uploading >= this.#maxFiles) {
      return { kind: 'too-many-files', limit: this.#maxFiles }
    }

    const pathValidation = validateBundlePath(rawPath, {
      allowRefusedExtensions: this.target.skill !== undefined,
    })
    if (pathValidation.kind === 'blocked') {
      return {
        kind: 'invalid-path',
        path: rawPath,
        reason: pathValidation.reason,
      }
    }

    const path = normalizeBundlePath(rawPath)
    if (this.target.kind === 'version' && this.target.deletePaths.has(path))
      return { kind: 'validation-failed' }
    const pathProblem = validatePreparedStaticSitePath(
      path,
      this.#seenPathsLower,
    )
    if (pathProblem) return pathProblem

    const knownMimeType = staticSiteMimeType(path)
    if (!knownMimeType && !this.target.skill)
      return { kind: 'unsupported-type', path }
    if (file.size > MAX_STATIC_SITE_FILE_BYTES) {
      return {
        kind: 'file-too-large',
        path,
        limitBytes: MAX_STATIC_SITE_FILE_BYTES,
      }
    }
    const nextTotalSize = this.#totalSizeBytes + file.size
    if (nextTotalSize > MAX_STATIC_SITE_TOTAL_BYTES) {
      return { kind: 'too-large', limitBytes: MAX_STATIC_SITE_TOTAL_BYTES }
    }
    if (nextTotalSize > this.quotaRemainingBytes) {
      return { kind: 'quota-exceeded' }
    }

    const pathLower = path.toLowerCase()
    this.#seenPathsLower.add(pathLower)
    this.#totalSizeBytes = nextTotalSize
    this.#uploading += 1
    let stored: StoredFile | null = null
    try {
      stored = await this.#storeFile(file, path, knownMimeType)
    } finally {
      this.#uploading -= 1
      if (stored?.kind !== 'ok') {
        this.#seenPathsLower.delete(pathLower)
        this.#totalSizeBytes -= file.size
      }
    }
    if (stored.kind !== 'ok') return stored
    this.files.push(stored.uploaded)
    return { kind: 'ok' }
  }

  async #storeFile(
    file: File,
    path: string,
    knownMimeType: string | null,
  ): Promise<StoredFile> {
    const body = await file.arrayBuffer()
    const mimeType = knownMimeType ?? skillFileMimeType(body)
    const entrypointKind = staticSiteEntrypointKind(path)
    const uploaded: UploadedStaticSiteFile = {
      id: nanoid(16),
      path,
      r2Key: `${this.r2Prefix}${path.slice(1)}`,
      mimeType,
      sizeBytes: file.size,
      sha256: await computeFileSha256(body),
      derivedTitle: entrypointKind
        ? extractTitleFromBytes(body, entrypointKind, {
            shareableId: this.shareableId,
            fileName: path,
          })
        : null,
    }

    try {
      await putArtifact(env.BUCKET, uploaded.r2Key, body, {
        contentType: uploaded.mimeType,
      })
    } catch (err) {
      logErrorDiagnostic('static_site_r2_put_failed', err, {
        shareable_id: this.shareableId,
        version_id: this.versionId,
        path,
        r2_key: uploaded.r2Key,
      })
      return { kind: 'storage-failed' }
    }
    return { kind: 'ok', uploaded }
  }

  async commit(
    this: StaticSiteBundleCreateSession,
    visibility: Visibility,
    initialGrantEmails: ReadonlyArray<string> = [],
    requestedLinkExpiresAt?: string | null,
  ): Promise<UploadStaticSiteBundleResult> {
    this.#close()

    const publisher =
      this.target.authority?.kind === 'publisher' ? this.target.authority : null
    if (
      publisher &&
      (visibility !== 'private' ||
        initialGrantEmails.length > 0 ||
        requestedLinkExpiresAt != null ||
        this.target.destination.containerKind !== 'inbox' ||
        this.target.stableKey !== null ||
        this.accounting.workspaceId !== publisher.workspaceId)
    ) {
      await this.abortUploadedFiles()
      return { kind: 'invalid-container' }
    }
    const entrypointFile = this.entrypointFile()
    if (!entrypointFile) {
      await this.abortUploadedFiles()
      return { kind: 'missing-entrypoint' }
    }

    const effectiveVisibility = visibilityForContainer(
      visibility,
      this.target.destination.containerKind,
    )
    const linkWrite = await resolveLinkSharingWrite(this.db, {
      workspaceId: this.accounting.workspaceId,
      shareableId: this.shareableId,
      currentVisibility: null,
      currentLinkExpiresAt: null,
      nextVisibility: effectiveVisibility,
      requestedLinkExpiresAt,
      now: this.now,
    })
    if (linkWrite.kind !== 'ok') {
      await this.abortUploadedFiles()
      return linkWrite
    }

    const grantEmails = normalizeGrantEmails(
      initialGrantEmails,
      this.user.email ?? null,
    )
    if (grantEmails.length > MAX_GRANT_EMAILS) {
      await this.abortUploadedFiles()
      return { kind: 'too-many-grants', limit: MAX_GRANT_EMAILS }
    }
    if (await containsBotGrantEmail(this.db, grantEmails)) {
      await this.abortUploadedFiles()
      return { kind: 'bot-artifact-grant-unsupported' }
    }
    const contributorReserved = await reserveContributorSlot(this.db, {
      workspaceId: this.accounting.workspaceId,
      userId: this.user.id,
      now: this.now,
      limit: this.accounting.contributorGuardrailLimit,
    })
    if (contributorReserved.kind === 'workspace-access-revoked') {
      await this.abortUploadedFiles()
      return { kind: 'workspace-access-revoked' }
    }
    if (contributorReserved.kind === 'over-limit') {
      await this.abortUploadedFiles()
      return { kind: 'contributor-limit-exceeded' }
    }
    if (contributorReserved.kind === 'workspace-missing') {
      console.error('reserve_contributor_workspace_missing', {
        workspace_id: this.accounting.workspaceId,
        user_id: this.user.id,
      })
      await this.abortUploadedFiles()
      return { kind: 'storage-failed' }
    }
    const contributorSlot = contributorReserved.slot

    const reserved = await reserveQuota(
      this.db,
      this.accounting.workspaceId,
      this.#totalSizeBytes,
      this.now,
    )
    if (reserved === 'over-quota') {
      await releaseContributorSlot(this.db, contributorSlot)
      await this.abortUploadedFiles()
      return { kind: 'quota-exceeded' }
    }
    if (reserved === 'workspace-missing') {
      console.error('reserve_quota_workspace_missing', {
        workspace_id: this.accounting.workspaceId,
        shareable_id: this.shareableId,
      })
      await releaseContributorSlot(this.db, contributorSlot)
      await this.abortUploadedFiles()
      return { kind: 'storage-failed' }
    }

    const sha256 = await this.computeBundleSha256()
    const versionFileRows = this.versionFileRows()

    const shareableValues = {
      id: this.shareableId,
      workspace_id: this.accounting.workspaceId,
      owner_user_id: this.user.id,
      slug: null,
      name: this.#artifactName(entrypointFile),
      derived_title: entrypointFile.derivedTitle,
      title_override: null,
      description: null,
      artifact_kind: this.#shareableKind,
      visibility: effectiveVisibility,
      link_expires_at: linkWrite.linkExpiresAt,
      current_version_id: this.versionId,
      created_at: this.now,
      updated_at: this.now,
      container_id: this.target.destination.containerId,
      last_accessed_at: null,
      created_by_agent_profile_id: this.target.agentProfileId,
      created_by_publisher_client_id: publisher?.publisherClientId ?? null,
      created_via: this.target.createdVia,
    }
    const shareableInsert = publisher
      ? this.db
          .insertInto('shareables')
          .columns(
            Object.keys(shareableValues) as (keyof typeof shareableValues)[],
          )
          .expression((eb) =>
            eb
              .selectFrom('users')
              .where('users.id', '=', this.user.id)
              .where(publisherAuthoritySql(this.user.id, publisher))
              .where(
                sql<boolean>`EXISTS (SELECT 1 FROM artifact_containers WHERE id = ${shareableValues.container_id} AND workspace_id = ${publisher.workspaceId} AND owner_user_id = ${this.user.id} AND kind = 'inbox')`,
              )
              .select(
                Object.entries(shareableValues).map(([column, value]) =>
                  eb.val(value).as(column),
                ),
              ),
          )
      : this.db
          .insertInto('shareables')
          .columns(
            Object.keys(shareableValues) as (keyof typeof shareableValues)[],
          )
          .expression((eb) =>
            eb
              .selectFrom('users')
              .where('users.id', '=', this.user.id)
              .where(
                uploadPlacementSql(
                  this.user,
                  shareableValues.container_id,
                  this.target.authority,
                ),
              )
              .select(
                Object.entries(shareableValues).map(([column, value]) =>
                  eb.val(value).as(column),
                ),
              ),
          )
    const attemptValues =
      effectiveVisibility === 'link'
        ? await linkPublicationAttemptValues(this.db, {
            workspaceId: this.accounting.workspaceId,
            shareableId: this.shareableId,
            now: this.now,
          })
        : null
    const queries: Compilable<unknown>[] = placementAssertionQueries(
      this.db,
      this.accounting.workspaceId,
      this.shareableId,
      uploadPlacementSql(
        this.user,
        shareableValues.container_id,
        this.target.authority,
      ),
      this.now,
    )
    if (attemptValues) {
      queries.push(
        this.db.insertInto('link_publication_attempts').values(attemptValues),
      )
    }
    queries.push(shareableInsert)
    if (attemptValues) {
      queries.push(
        deleteUnconsumedLinkPublicationAttemptQuery(
          this.db,
          this.accounting.workspaceId,
          this.shareableId,
        ),
      )
    }
    queries.push(
      ...finalizeContributorSlotQueries(this.db, contributorSlot, this.now),
      this.db.insertInto('versions').values({
        id: this.versionId,
        shareable_id: this.shareableId,
        artifact_kind: 'static_site',
        status: 'published',
        entrypoint_path: entrypointFile.path,
        r2_key: entrypointFile.r2Key,
        size_bytes: this.files.reduce(
          (total, file) => total + file.sizeBytes,
          0,
        ),
        sha256,
        fallback_to_index:
          staticSiteEntrypointKind(entrypointFile.path) === 'html' ? 1 : 0,
        created_by_id: this.user.id,
        created_by_agent_profile_id: this.target.agentProfileId,
        created_by_publisher_client_id: publisher?.publisherClientId ?? null,
        created_at: this.now,
        published_at: this.now,
      }),
      ...chunkArray(versionFileRows, VERSION_FILE_INSERT_CHUNK_SIZE).map(
        (rows) => this.db.insertInto('version_files').values(rows),
      ),
      ...(await this.#skillQueries(this.files)),
    )
    if (grantEmails.length > 0) {
      queries.push(
        ...insertGrantEmailQueries(
          this.db,
          this.shareableId,
          grantEmails,
          this.user.id,
          this.now,
          { ignoreDuplicates: true },
        ),
      )
    }
    if (this.target.stableKey !== null) {
      queries.push(
        artifactKeyInsertQuery(this.db, {
          workspaceId: this.accounting.workspaceId,
          ownerUserId: this.user.id,
          containerId: this.target.destination.containerId,
          stableKey: this.target.stableKey,
          shareableId: this.shareableId,
          now: this.now,
        }),
      )
    }
    queries.push(
      artifactCreatedEventQuery(this.db, { versionId: this.versionId }),
    )
    const slackNotification =
      this.target.kind === 'create'
        ? await slackNotificationEnqueueQuery(this.db, {
            containerId: this.target.destination.containerId,
            visibility: effectiveVisibility,
            slackNotify: this.slackNotify,
            shareableId: this.shareableId,
            now: this.now,
          })
        : { query: null, suppressed: false }
    if (slackNotification.query) queries.push(slackNotification.query)
    if (attemptValues) {
      queries.push(
        deleteLinkPublicationAttemptQuery(
          this.db,
          this.accounting.workspaceId,
          this.shareableId,
        ),
      )
    }

    try {
      await runD1Batch(this.db, ...queries)
    } catch (err) {
      await Promise.all([
        this.abortUploadedFiles(),
        releaseContributorSlot(this.db, contributorSlot),
        releaseQuota(
          this.db,
          this.accounting.workspaceId,
          this.#totalSizeBytes,
          this.now,
        ),
      ])
      if (isLinkPublicationError(err, 'link publication mutation missing'))
        return { kind: 'invalid-container' }
      if (isLinkPublicationError(err, 'link publication quota exceeded')) {
        return await buildLinkPublishRateLimitFailure(this.db, {
          workspaceId: this.accounting.workspaceId,
          refusedShareableId: this.shareableId,
          now: this.now,
        })
      }
      const keyConflict = await didArtifactKeyConflict(this.db, err, {
        ownerUserId: this.user.id,
        containerId: this.target.destination.containerId,
        stableKey: this.target.stableKey,
      })
      const idConflict =
        !keyConflict &&
        (hasShareableIdPrimaryKeyConflictMessage(err) ||
          (isSqliteConstraintError(err) &&
            (await didShareableIdAppearAfterBatchFailure(
              this.db,
              this.shareableId,
            ))))
      if (keyConflict) return { kind: 'key-conflict' }
      if (idConflict) return { kind: 'id-exhausted' }
      logErrorDiagnostic('static_site_d1_commit_failed', err, {
        shareable_id: this.shareableId,
        version_id: this.versionId,
        file_count: this.files.length,
        total_size_bytes: this.#totalSizeBytes,
      })
      return { kind: 'storage-failed' }
    }

    scheduleWorkspaceSearch(
      this.accounting.workspaceId,
      this.notificationOptions?.waitUntil,
    )
    return {
      kind: 'ok',
      id: this.shareableId,
      versionId: this.versionId,
      visibility: effectiveVisibility,
      linkExpiresAt: linkWrite.linkExpiresAt,
      ...(slackNotification.suppressed
        ? { slackNotificationSuppressed: true as const }
        : {}),
    }
  }

  async commitVersion(
    this: StaticSiteBundleVersionSession,
  ): Promise<UpdateStaticSiteBundleResult> {
    this.#close()
    const versionTarget = this.target
    const publisher =
      versionTarget.authority?.kind === 'publisher'
        ? versionTarget.authority
        : null
    const agentAuthority = publisher
      ? null
      : cliWriteAuthority(versionTarget.authority)
    if (agentAuthority === 'denied') {
      await this.abortUploadedFiles()
      return { kind: 'not-found' }
    }

    const writable = await findWritableShareable(
      this.db,
      this.user,
      this.shareableId,
      versionTarget.authority,
      'version',
    )
    if (!writable) {
      await this.abortUploadedFiles()
      return { kind: 'not-found' }
    }

    if (
      versionTarget.baseVersionId &&
      writable.current_version_id !== versionTarget.expectedCurrentVersionId
    ) {
      await this.abortUploadedFiles()
      return {
        kind: 'version-conflict',
        currentVersionId: writable.current_version_id,
      }
    }
    const exclusions = JSON.stringify([
      ...versionTarget.deletePaths,
      ...this.files.map((file) => file.path),
    ])
    const manifest = [
      ...versionTarget.baseFiles.filter(
        (file) =>
          !versionTarget.deletePaths.has(file.path) &&
          !this.files.some((sent) => sent.path === file.path),
      ),
      ...this.files,
    ]
    const logicalBytes = manifest.reduce(
      (total, file) => total + file.sizeBytes,
      0,
    )
    const seen = new Set<string>()
    const duplicate = manifest.find((file) => {
      const key = file.path.toLowerCase()
      if (seen.has(key)) return true
      seen.add(key)
      return false
    })
    if (duplicate) {
      await this.abortUploadedFiles()
      return { kind: 'duplicate-path', path: duplicate.path }
    }
    if (
      manifest.length > this.#maxFiles ||
      logicalBytes > MAX_STATIC_SITE_TOTAL_BYTES
    ) {
      await this.abortUploadedFiles()
      return manifest.length > this.#maxFiles
        ? { kind: 'too-many-files', limit: this.#maxFiles }
        : { kind: 'too-large', limitBytes: MAX_STATIC_SITE_TOTAL_BYTES }
    }
    // These expressions are evaluated again by D1, inside the publish batch.
    const inheritedCount = sql<number>`(SELECT COUNT(*) FROM version_files WHERE version_id = ${versionTarget.baseVersionId} AND path NOT IN (SELECT value FROM json_each(${exclusions})))`
    const inheritedBytes = sql<number>`(SELECT COALESCE(SUM(size_bytes), 0) FROM version_files WHERE version_id = ${versionTarget.baseVersionId} AND path NOT IN (SELECT value FROM json_each(${exclusions})))`
    const entrypointFile = this.entrypointFile(manifest)
    if (!entrypointFile) {
      await this.abortUploadedFiles()
      return { kind: 'missing-entrypoint' }
    }

    const reserved =
      versionTarget.baseVersionId !== null && this.#totalSizeBytes === 0
        ? 'ok'
        : await reserveQuota(
            this.db,
            this.accounting.workspaceId,
            this.#totalSizeBytes,
            this.now,
          )
    if (reserved === 'over-quota') {
      await this.abortUploadedFiles()
      return { kind: 'quota-exceeded' }
    }
    if (reserved === 'workspace-missing') {
      console.error('reserve_quota_workspace_missing', {
        workspace_id: this.accounting.workspaceId,
        shareable_id: this.shareableId,
      })
      await this.abortUploadedFiles()
      return { kind: 'storage-failed' }
    }

    const sha256 = await this.computeBundleSha256(manifest)
    const versionFileRows = this.versionFileRows()
    const fallbackToIndex =
      staticSiteEntrypointKind(entrypointFile.path) === 'html' ? 1 : 0

    const versionQueries: Compilable<unknown>[] = [
      this.db
        .insertInto('versions')
        .columns([
          'id',
          'shareable_id',
          'artifact_kind',
          'status',
          'entrypoint_path',
          'r2_key',
          'size_bytes',
          'sha256',
          'fallback_to_index',
          'created_by_id',
          'created_by_agent_profile_id',
          'created_by_publisher_client_id',
          'created_at',
          'published_at',
          'label',
        ])
        .expression((eb) =>
          eb
            .selectFrom('shareables')
            .select([
              sql<string>`${this.versionId}`.as('id'),
              sql<string>`${this.shareableId}`.as('shareable_id'),
              sql<'static_site'>`'static_site'`.as('artifact_kind'),
              sql<'published'>`'published'`.as('status'),
              sql<string>`${entrypointFile.path}`.as('entrypoint_path'),
              sql<string>`${entrypointFile.r2Key}`.as('r2_key'),
              sql<number>`${logicalBytes}`.as('size_bytes'),
              sql<string>`${sha256}`.as('sha256'),
              sql<number>`${fallbackToIndex}`.as('fallback_to_index'),
              sql<string>`${this.user.id}`.as('created_by_id'),
              sql<string | null>`${versionTarget.agentProfileId}`.as(
                'created_by_agent_profile_id',
              ),
              sql<string | null>`${publisher?.publisherClientId ?? null}`.as(
                'created_by_publisher_client_id',
              ),
              sql<string>`${this.now}`.as('created_at'),
              sql<string>`${this.now}`.as('published_at'),
              sql<string | null>`${versionTarget.label}`.as('label'),
            ])
            .where('id', '=', this.shareableId)
            .where('workspace_id', '=', this.accounting.workspaceId)
            .where('artifact_kind', '=', this.#shareableKind)
            .where(
              sql<boolean>`${inheritedCount} + ${this.files.length} <= ${this.#maxFiles}`,
            )
            .where(
              sql<boolean>`${inheritedBytes} + ${this.#totalSizeBytes} <= ${MAX_STATIC_SITE_TOTAL_BYTES}`,
            )
            .where(
              writableShareableSql(
                this.user,
                versionTarget.authority,
                'version',
              ),
            )
            .$if(versionTarget.touchArtifactKeyId !== null, (q) =>
              q.where(
                uploadPlacementSql(
                  this.user,
                  sql.ref('shareables.container_id'),
                  versionTarget.authority,
                ),
              ),
            )
            .$if(versionTarget.expectedCurrentVersionId !== null, (q) =>
              q.where(
                'current_version_id',
                '=',
                versionTarget.expectedCurrentVersionId!,
              ),
            ),
        ),
      this.db
        .insertInto('version_files')
        .columns([
          'id',
          'version_id',
          'path',
          'r2_key',
          'size_bytes',
          'sha256',
          'mime_type',
          'scan_flags',
          'created_at',
        ])
        .expression((eb) =>
          eb
            .selectFrom('version_files as base')
            .select([
              sql<string>`lower(hex(randomblob(16)))`.as('id'),
              sql<string>`${this.versionId}`.as('version_id'),
              'base.path',
              'base.r2_key',
              'base.size_bytes',
              'base.sha256',
              'base.mime_type',
              'base.scan_flags',
              sql<string>`${this.now}`.as('created_at'),
            ])
            .where('base.version_id', '=', versionTarget.baseVersionId ?? '')
            .where(
              sql<boolean>`base.path NOT IN (SELECT value FROM json_each(${exclusions}))`,
            )
            .where(
              eb.exists(
                eb
                  .selectFrom('versions')
                  .select('id')
                  .where('id', '=', this.versionId),
              ),
            )
            .where(
              eb.exists(
                eb
                  .selectFrom('shareables')
                  .select('id')
                  .where('id', '=', this.shareableId)
                  .where('workspace_id', '=', this.accounting.workspaceId)
                  .where('artifact_kind', '=', this.#shareableKind)
                  .where(
                    'current_version_id',
                    '=',
                    versionTarget.expectedCurrentVersionId ?? '',
                  )
                  .where(
                    writableShareableSql(
                      this.user,
                      versionTarget.authority,
                      'version',
                    ),
                  ),
              ),
            ),
        ),
      ...chunkArray(versionFileRows, VERSION_FILE_INSERT_CHUNK_SIZE).map(
        (rows) =>
          this.db
            .insertInto('version_files')
            .columns([
              'id',
              'version_id',
              'path',
              'r2_key',
              'mime_type',
              'size_bytes',
              'sha256',
              'scan_flags',
              'created_at',
            ])
            .expression((eb) =>
              eb
                .selectFrom(sql`json_each(${JSON.stringify(rows)})`.as('sent'))
                .select([
                  sql<string>`json_extract(sent.value, '$.id')`.as('id'),
                  sql<string>`${this.versionId}`.as('version_id'),
                  sql<string>`json_extract(sent.value, '$.path')`.as('path'),
                  sql<string>`json_extract(sent.value, '$.r2_key')`.as(
                    'r2_key',
                  ),
                  sql<string>`json_extract(sent.value, '$.mime_type')`.as(
                    'mime_type',
                  ),
                  sql<number>`json_extract(sent.value, '$.size_bytes')`.as(
                    'size_bytes',
                  ),
                  sql<string>`json_extract(sent.value, '$.sha256')`.as(
                    'sha256',
                  ),
                  sql<null>`NULL`.as('scan_flags'),
                  sql<string>`${this.now}`.as('created_at'),
                ])
                .where(
                  eb.exists(
                    eb
                      .selectFrom('versions')
                      .select('id')
                      .where('id', '=', this.versionId),
                  ),
                ),
            ),
      ),
      ...(await this.#skillQueries(manifest)),
      this.db
        .updateTable('shareables')
        .set({
          ...(agentAuthority !== null ||
          versionTarget.preserveArtifactIdentity ||
          !this.files.includes(entrypointFile)
            ? {}
            : { name: this.#artifactName(entrypointFile) }),
          artifact_kind: this.#shareableKind,
          ...(versionTarget.preserveArtifactIdentity ||
          !this.files.includes(entrypointFile)
            ? {}
            : { derived_title: entrypointFile.derivedTitle }),
          current_version_id: this.versionId,
          updated_at: this.now,
        })
        .where(
          sql<boolean>`EXISTS (SELECT 1 FROM versions WHERE id = ${this.versionId})`,
        )
        .where('id', '=', this.shareableId)
        .where('workspace_id', '=', this.accounting.workspaceId)
        .where('artifact_kind', '=', this.#shareableKind)
        .where(
          writableShareableSql(this.user, versionTarget.authority, 'version'),
        )
        .$if(versionTarget.touchArtifactKeyId !== null, (q) =>
          q.where(
            uploadPlacementSql(
              this.user,
              sql.ref('shareables.container_id'),
              versionTarget.authority,
            ),
          ),
        )
        .$if(versionTarget.expectedCurrentVersionId !== null, (q) =>
          q.where(
            'current_version_id',
            '=',
            versionTarget.expectedCurrentVersionId!,
          ),
        ),
    ]
    if (versionTarget.touchArtifactKeyId !== null) {
      versionQueries.push(
        artifactKeyTouchQuery(
          this.db,
          versionTarget.touchArtifactKeyId,
          this.now,
          this.versionId,
        ),
      )
    }
    versionQueries.push(
      versionPublishedEventQuery(this.db, { versionId: this.versionId }),
    )
    let versionInsertResult: unknown
    let number: number | undefined
    try {
      const results = await runD1BatchWithResults(
        this.db,
        ...placementAssertionQueries(
          this.db,
          this.accounting.workspaceId,
          this.shareableId,
          sql<boolean>`EXISTS (SELECT 1 FROM shareables WHERE id = ${this.shareableId}
            AND ${writableShareableSql(this.user, versionTarget.authority, 'version')}
            AND shareables.workspace_id = ${this.user.workspaceId}
            AND ${
              agentAuthority !== null ||
              versionTarget.touchArtifactKeyId !== null
                ? uploadPlacementSql(
                    this.user,
                    sql.ref('shareables.container_id'),
                    versionTarget.authority,
                  )
                : sql<boolean>`1 = 1`
            })`,
          this.now,
        ),
        ...versionQueries,
        this.db
          .selectFrom('versions')
          .select('number')
          .where('id', '=', this.versionId),
      )
      versionInsertResult = results[2]
      // A guarded insert can be empty; that path returns a conflict below.
      number = batchRows<{ number: number }>(results.at(-1))[0]?.number
    } catch (err) {
      const placementDenied = isLinkPublicationError(
        err,
        'link publication mutation missing',
      )
      if (!placementDenied)
        logErrorDiagnostic('static_site_version_d1_commit_failed', err, {
          shareable_id: this.shareableId,
          version_id: this.versionId,
          file_count: this.files.length,
          total_size_bytes: this.#totalSizeBytes,
        })
      await this.abortUploadedFiles()
      await releaseQuota(
        this.db,
        this.accounting.workspaceId,
        this.#totalSizeBytes,
        this.now,
      )
      if (
        !(await findWritableShareable(
          this.db,
          this.user,
          this.shareableId,
          versionTarget.authority,
          'version',
        ))
      ) {
        return { kind: 'not-found' }
      }
      if (versionTarget.expectedCurrentVersionId !== null) {
        const latest = await this.db
          .selectFrom('shareables')
          .select('current_version_id')
          .where('id', '=', this.shareableId)
          .executeTakeFirst()
        if (
          latest &&
          latest.current_version_id !== versionTarget.expectedCurrentVersionId
        ) {
          return {
            kind: 'version-conflict',
            currentVersionId: latest.current_version_id,
          }
        }
      }
      if (placementDenied) return { kind: 'not-found' }
      return { kind: 'storage-failed' }
    }

    if (batchMutationCount(versionInsertResult) === 0) {
      await this.abortUploadedFiles()
      await releaseQuota(
        this.db,
        this.accounting.workspaceId,
        this.#totalSizeBytes,
        this.now,
      )
      const writableAfterCommit = await findWritableShareable(
        this.db,
        this.user,
        this.shareableId,
        versionTarget.authority,
        'version',
      )
      if (!writableAfterCommit) return { kind: 'not-found' }
      if (versionTarget.expectedCurrentVersionId !== null) {
        const latest = await this.db
          .selectFrom('shareables')
          .select('current_version_id')
          .where('id', '=', this.shareableId)
          .executeTakeFirst()
        if (
          latest?.current_version_id !== versionTarget.expectedCurrentVersionId
        ) {
          return {
            kind: 'version-conflict',
            currentVersionId: latest?.current_version_id ?? null,
          }
        }
      }
      const limits = await this.db
        .selectNoFrom([inheritedCount.as('count'), inheritedBytes.as('bytes')])
        .executeTakeFirstOrThrow()
      if (Number(limits.count) + this.files.length > this.#maxFiles)
        return { kind: 'too-many-files', limit: this.#maxFiles }
      if (
        Number(limits.bytes) + this.#totalSizeBytes >
        MAX_STATIC_SITE_TOTAL_BYTES
      )
        return { kind: 'too-large', limitBytes: MAX_STATIC_SITE_TOTAL_BYTES }
      return { kind: 'storage-failed' }
    }

    scheduleWorkspaceSearch(
      this.accounting.workspaceId,
      this.notificationOptions?.waitUntil,
    )
    await pruneVersionsAfterPublish(this.db, this.shareableId)
    await scheduleArtifactVersionChanged(
      this.shareableId,
      this.versionId,
      this.notificationOptions,
    )

    return {
      kind: 'ok',
      id: this.shareableId,
      versionId: this.versionId,
      number: number!,
    }
  }

  async abort(): Promise<void> {
    if (this.#closed) return
    this.#closed = true
    await this.abortUploadedFiles()
  }

  #assertOpen(): void {
    if (this.#closed) throw new Error('static_site_upload_session_closed')
  }

  #close(): void {
    this.#assertOpen()
    this.#closed = true
  }

  private async abortUploadedFiles(): Promise<void> {
    await compensateStaticSiteR2(this.r2Prefix, this.shareableId)
  }

  private entrypointFile(files = this.files) {
    if (this.target.skill)
      return files.find((file) => file.path === SKILL_ENTRYPOINT) ?? null
    return (
      files.find((file) => file.path.toLowerCase() === '/index.html') ??
      files.find((file) => file.path.toLowerCase() === '/index.md') ??
      null
    )
  }

  #artifactName(entrypointFile: UploadedStaticSiteFile): string {
    return (
      this.target.skill?.name ??
      entrypointFile.derivedTitle ??
      entrypointFile.path.slice(1)
    )
  }

  async #skillQueries(
    files: ReadonlyArray<UploadedStaticSiteFile>,
  ): Promise<Compilable<unknown>[]> {
    const skill = this.target.skill
    if (!skill) return []
    const folderSha256 = await skillFolderSha256(files)
    this.#skillFolderSha256 = folderSha256
    return [
      this.db
        .insertInto('skill_versions')
        .columns([
          'version_id',
          'name',
          'description',
          'folder_sha256',
          'source_url',
        ])
        .expression((eb) =>
          eb
            .selectFrom('versions')
            .select([
              'versions.id',
              sql<string>`${skill.name}`.as('name'),
              sql<string>`${skill.description}`.as('description'),
              sql<string>`${folderSha256}`.as('folder_sha256'),
              sql<string | null>`${skill.sourceUrl}`.as('source_url'),
            ])
            .where('versions.id', '=', this.versionId),
        ),
      this.db
        .insertInto('activities')
        .columns([
          'id',
          'workspace_id',
          'actor_user_id',
          'type',
          'subject_type',
          'subject_id',
          'payload',
          'created_at',
        ])
        .expression((eb) =>
          eb
            .selectFrom('versions')
            .select([
              eb.val(nanoid()).as('id'),
              eb.val(this.accounting.workspaceId).as('workspace_id'),
              eb.val(this.user.id).as('actor_user_id'),
              eb.val('skill.version.publish').as('type'),
              eb.val('shareable').as('subject_type'),
              'versions.shareable_id as subject_id',
              skillPublishPayload(skill).as('payload'),
              eb.val(this.now).as('created_at'),
            ])
            .where('versions.id', '=', this.versionId),
        ),
      ...(skill.source === 'copy'
        ? [
            this.db.insertInto('skill_copies').values({
              shareable_id: this.shareableId,
              source_shareable_id: skill.copiedFrom.shareableId,
              source_version_id: skill.copiedFrom.versionId,
              source_name: skill.copiedFrom.name,
              source_number: sql<number>`(SELECT number FROM versions WHERE id = ${skill.copiedFrom.versionId} AND status = 'published')`,
              copied_at: this.now,
            }),
          ]
        : []),
    ]
  }

  private async computeBundleSha256(files = this.files): Promise<string> {
    return await computeFileSha256(
      new TextEncoder().encode(
        files
          .map((file) => `${file.path}\0${file.sizeBytes}\0${file.sha256}`)
          .sort()
          .join('\n'),
      ).buffer,
    )
  }

  private versionFileRows() {
    return this.files.map((file) => ({
      id: file.id,
      version_id: this.versionId,
      path: file.path,
      r2_key: file.r2Key,
      mime_type: file.mimeType,
      size_bytes: file.sizeBytes,
      sha256: file.sha256,
      scan_flags: null,
      created_at: this.now,
    }))
  }
}

function skillPublishPayload(skill: SkillVersionManifest) {
  const common = sql`'name', ${skill.name}, 'number', versions.number, 'source', ${skill.source}, 'source_url', ${skill.sourceUrl}`
  switch (skill.source) {
    case 'restore':
    case 'rollback':
      return sql<string>`json_object(${common}, 'restored_from', ${skill.restoredFrom})`
    case 'copy':
      return sql<string>`json_object(${common}, 'copied_from', ${skill.copiedFrom.shareableId}, 'copied_from_name', ${skill.copiedFrom.name}, 'copied_from_number', ${skill.copiedFrom.number})`
    case 'folder':
    case 'follow':
    case 'github':
    case 'to':
      return sql<string>`json_object(${common})`
  }
}

async function compensateStaticSiteR2(
  r2Prefix: string,
  shareableId: string,
): Promise<void> {
  await deleteArtifactsByPrefix(env.BUCKET, r2Prefix).catch((err) => {
    logErrorDiagnostic('r2_compensation_failed', err, {
      shareable_id: shareableId,
      r2_prefix: r2Prefix,
    })
  })
}

function quotaRemainingBytesForSession(
  plan: BillingPlan | null | undefined,
  subscriptionStatus: string,
  storageUsedBytes: number,
  storageQuotaBytes: number,
): number {
  if (allowsStorageOverage(plan, subscriptionStatus)) {
    return Number.MAX_SAFE_INTEGER
  }
  return Math.max(storageQuotaBytes - storageUsedBytes, 0)
}

function insertGrantEmailQueries(
  db: Kysely<DB>,
  shareableId: string,
  emails: ReadonlyArray<string>,
  grantedBy: string,
  grantedAt: string,
  opts: { ignoreDuplicates?: boolean } = {},
): Compilable<unknown>[] {
  return chunkArray(emails, 25).map((chunk) => {
    const query = db.insertInto('shareable_grants').values(
      chunk.map((email) => ({
        shareable_id: shareableId,
        granted_email: email,
        granted_at: grantedAt,
        granted_by: grantedBy,
      })),
    )
    if (!opts.ignoreDuplicates) return query
    return query.onConflict((oc) =>
      oc.columns(['shareable_id', 'granted_email']).doNothing(),
    )
  })
}
