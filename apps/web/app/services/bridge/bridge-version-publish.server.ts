import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { type Kysely, sql, type Compilable } from 'kysely'
import type { DB } from '~/types/db'
import {
  type BridgeAuthority,
  type ExecuteBridgeRequestResult,
  resolveBridgeTarget,
  resolveFinalDestination,
  publicContextFresh,
  bridgeGrantLimitReached,
  type BridgeTarget,
  PROJECT_NAME_ATTEMPTS,
  type PreparedBridgeArtifact,
  bridgeTargetScopeSql,
  bridgeTargetVisibilitySql,
  bridgeGrantAvailableForVisibilitySql,
  VERSION_FILE_INSERT_CHUNK_SIZE,
  bridgeGrantQuery,
} from './bridge-publish-support.server'
import type {
  TrustedBridgeContext,
  BridgeIntent,
} from './bridge-request-validation.server'
import {
  type BoundBridgeRequest,
  resolveConversation,
} from './bridge-conversation-binding.server'
import type {
  VerifiedBridgeFile,
  BridgeRequestSuccess,
} from './bridge-publish-types.server'
import {
  ARTIFACT_UPLOAD_LIMITS,
  STATIC_SITE_UPLOAD_LIMITS,
} from '~/lib/product-contracts'
import {
  notifyArtifactVersionChanged,
  generateUniqueShareableId,
} from '../shareable/shareables.server'
import {
  prepareUpload,
  reserveQuota,
  releaseQuota,
} from '../upload/upload-quota.server'
import {
  putArtifact,
  deleteArtifact,
  deleteArtifactsByPrefix,
} from '../storage.server'
import { env } from 'cloudflare:workers'
import { scheduleWorkspaceSearch } from '../search-index/schedule.server'
import { pruneVersionsAfterPublish } from '../version-retention.server'
import { readBridgeResult } from './bridge-request-lease.server'
import { commitBridgePublish } from './bridge-artifact-publish.server'
import { nanoid } from 'nanoid'
import { nowIso } from '~/lib/datetime'
import {
  staticSiteR2Prefix,
  isIgnoredStaticSiteUploadPath,
  normalizeBundlePath,
  staticSiteMimeType,
  staticSiteEntrypointKind,
} from '~/lib/static-site-bundle-paths'
import { validateBundlePath } from '../../../workers/lib/path-validator'
import { computeFileSha256 } from '~/lib/sha256'
import { extractTitleFromBytes } from '~/lib/extract-title'
import { fetchArtifactSourceBytes } from '../content.server'
import {
  visibilityChangePredicate,
  visibilityChangedEvent,
  versionPublishedEventQuery,
} from '../events.server'
import { chunkArray } from '~/lib/chunk-array'
import { runD1Batch } from '~/lib/d1-batch.server'
import { projectPlacementSql } from '~/modules/access'

export async function publishBridgeFileVersion(
  db: Kysely<DB>,
  authority: BridgeAuthority,
  context: TrustedBridgeContext,
  intent: BridgeIntent,
  binding: BoundBridgeRequest,
  leaseGeneration: string,
  requestFile: VerifiedBridgeFile,
  origin: string,
): Promise<ExecuteBridgeRequestResult> {
  if (!intent.targetArtifactId) return { kind: 'forbidden-target' }
  const target = await resolveBridgeTarget(
    db,
    authority,
    context,
    binding,
    intent.targetArtifactId,
  )
  if (!target) return { kind: 'forbidden-target' }
  if (target.artifactKind === 'static_site') {
    return { kind: 'forbidden-target' }
  }
  let file = requestFile.file
  let logicalFile = { name: requestFile.path, type: requestFile.mediaType }
  if (intent.operation === 'append') {
    if (
      target.artifactKind !== 'markdown_page' &&
      target.artifactKind !== 'html_page'
    ) {
      return { kind: 'forbidden-target' }
    }
    if (
      target.currentSizeBytes + requestFile.file.size >
      ARTIFACT_UPLOAD_LIMITS.totalBytes
    ) {
      return { kind: 'payload-too-large' }
    }
    const appended = await appendBridgeFile(target, requestFile.file)
    if (!appended) return { kind: 'upload-failed' }
    file = appended
    logicalFile = appended
  }
  const prepared = await prepareUpload(
    db,
    authority.workspaceId,
    target.id,
    file,
    logicalFile,
  )
  if (prepared.kind !== 'ok') {
    if (prepared.kind === 'too-large') return { kind: 'payload-too-large' }
    return prepared.kind === 'quota-exceeded'
      ? { kind: 'upload-failed' }
      : { kind: 'invalid-context' }
  }
  const reserved = await reserveQuota(
    db,
    authority.workspaceId,
    prepared.sizeBytes,
    prepared.now,
  )
  if (reserved !== 'ok') return { kind: 'upload-failed' }
  try {
    await putArtifact(env.BUCKET, prepared.r2Key, prepared.body, {
      contentType: prepared.contentType,
    })
  } catch {
    await releaseQuota(
      db,
      authority.workspaceId,
      prepared.sizeBytes,
      prepared.now,
    )
    return { kind: 'upload-failed' }
  }

  let failure: ExecuteBridgeRequestResult = { kind: 'upload-failed' }
  let replay: { kind: 'ok'; result: BridgeRequestSuccess } | null = null
  let retained = false
  try {
    const final = await resolveFinalDestination(db, authority, context, binding)
    if (final.kind !== 'ok') {
      failure = final
    } else if (
      context.conversation.kind === 'public_channel' &&
      !publicContextFresh(context, new Date())
    ) {
      failure = { kind: 'stale-context' }
    } else {
      const committed = await commitBridgeVersion(db, {
        authority,
        context,
        intent,
        binding: final.binding,
        target,
        leaseGeneration,
        prepared,
      })
      if (committed) {
        retained = true
        scheduleWorkspaceSearch(authority.workspaceId)
        await pruneVersionsAfterPublish(db, target.id)
        await notifyArtifactVersionChanged(target.id, prepared.versionId)
        const result = await readBridgeResult(db, {
          authorityId: authority.bridgeAuthorityId,
          requestId: context.requestId,
          requesterEmail: context.requester.verifiedEmail,
          origin,
          replayed: false,
        })
        if (result) return result
        return (await bridgeGrantLimitReached(
          db,
          target.id,
          context.requester.verifiedEmail,
        ))
          ? { kind: 'artifact-viewer-limit-reached' }
          : { kind: 'upload-failed' }
      }
      if (
        await bridgeGrantLimitReached(
          db,
          target.id,
          context.requester.verifiedEmail,
        )
      ) {
        failure = { kind: 'artifact-viewer-limit-reached' }
      }
    }
    replay = await readBridgeResult(db, {
      authorityId: authority.bridgeAuthorityId,
      requestId: context.requestId,
      requesterEmail: context.requester.verifiedEmail,
      origin,
      replayed: true,
    })
  } catch (error) {
    logErrorDiagnostic('bridge_post_stage_failed', error, {
      request_id: context.requestId,
    })
    failure = { kind: 'internal-error' }
  }
  if (!retained) {
    await Promise.all([
      deleteArtifact(env.BUCKET, prepared.r2Key).catch(() => undefined),
      releaseQuota(db, authority.workspaceId, prepared.sizeBytes, prepared.now),
    ])
  }
  if (replay) return replay
  return failure
}

export async function publishBridgeStaticSite(
  db: Kysely<DB>,
  authority: BridgeAuthority,
  context: TrustedBridgeContext,
  intent: BridgeIntent,
  binding: BoundBridgeRequest,
  leaseGeneration: string,
  files: readonly VerifiedBridgeFile[],
  origin: string,
): Promise<ExecuteBridgeRequestResult> {
  let target: BridgeTarget | null = null
  let shareableId: string
  if (intent.operation === 'update') {
    if (!intent.targetArtifactId) return { kind: 'forbidden-target' }
    target = await resolveBridgeTarget(
      db,
      authority,
      context,
      binding,
      intent.targetArtifactId,
    )
    if (!target || target.artifactKind !== 'static_site') {
      return { kind: 'forbidden-target' }
    }
    shareableId = target.id
  } else {
    const generated = await generateUniqueShareableId(db)
    if (generated.kind !== 'ok') return { kind: 'upload-failed' }
    shareableId = generated.id
  }
  const staged = await stageBridgeStaticSite(
    db,
    authority.workspaceId,
    shareableId,
    files,
  )
  if (staged.kind !== 'ok') return staged

  let failure: ExecuteBridgeRequestResult = { kind: 'upload-failed' }
  let replay: { kind: 'ok'; result: BridgeRequestSuccess } | null = null
  let retained = false
  try {
    const final = await resolveFinalDestination(db, authority, context, binding)
    if (final.kind !== 'ok') {
      failure = final
    } else if (
      context.conversation.kind === 'public_channel' &&
      !publicContextFresh(context, new Date())
    ) {
      failure = { kind: 'stale-context' }
    } else if (target) {
      const committed = await commitBridgeVersion(db, {
        authority,
        context,
        intent,
        binding: final.binding,
        target,
        leaseGeneration,
        prepared: staged.prepared,
      })
      if (committed) {
        retained = true
        scheduleWorkspaceSearch(authority.workspaceId)
        await pruneVersionsAfterPublish(db, target.id)
        await notifyArtifactVersionChanged(target.id, staged.prepared.versionId)
        const result = await readBridgeResult(db, {
          authorityId: authority.bridgeAuthorityId,
          requestId: context.requestId,
          requesterEmail: context.requester.verifiedEmail,
          origin,
          replayed: false,
        })
        if (result) return result
        return (await bridgeGrantLimitReached(
          db,
          target.id,
          context.requester.verifiedEmail,
        ))
          ? { kind: 'artifact-viewer-limit-reached' }
          : { kind: 'upload-failed' }
      }
      if (
        await bridgeGrantLimitReached(
          db,
          target.id,
          context.requester.verifiedEmail,
        )
      ) {
        failure = { kind: 'artifact-viewer-limit-reached' }
      }
    } else {
      let currentBinding = final.binding
      for (let attempt = 0; attempt < PROJECT_NAME_ATTEMPTS; attempt += 1) {
        const committed = await commitBridgePublish(db, {
          authority,
          context,
          intent,
          binding: currentBinding,
          leaseGeneration,
          prepared: staged.prepared,
          shareableId,
        })
        if (committed.kind === 'ok') {
          retained = true
          scheduleWorkspaceSearch(authority.workspaceId)
          await notifyArtifactVersionChanged(
            shareableId,
            staged.prepared.versionId,
          )
          const result = await readBridgeResult(db, {
            authorityId: authority.bridgeAuthorityId,
            requestId: context.requestId,
            requesterEmail: context.requester.verifiedEmail,
            origin,
            replayed: false,
          })
          if (result) return result
          return { kind: 'upload-failed' }
        }
        failure = committed
        if (committed.kind === 'project-name-conflict') continue
        if (committed.kind !== 'conversation-identity-conflict') break
        const resolved = await resolveConversation(
          db,
          authority.bridgeAuthorityId,
          context.conversation.ids,
        )
        if (resolved.kind !== 'ok' || !resolved.mapping) break
        currentBinding = {
          ...currentBinding,
          mapping: resolved.mapping,
          mappingCreated: false,
          projectCreated: false,
        }
      }
    }
    replay = await readBridgeResult(db, {
      authorityId: authority.bridgeAuthorityId,
      requestId: context.requestId,
      requesterEmail: context.requester.verifiedEmail,
      origin,
      replayed: true,
    })
  } catch (error) {
    logErrorDiagnostic('bridge_static_site_post_stage_failed', error, {
      request_id: context.requestId,
    })
    failure = { kind: 'internal-error' }
  }
  if (!retained) {
    await Promise.all([
      deleteArtifactsByPrefix(env.BUCKET, staged.prefix).catch(() => undefined),
      releaseQuota(
        db,
        authority.workspaceId,
        staged.prepared.sizeBytes,
        staged.prepared.now,
      ),
    ])
  }
  if (replay) return replay
  return failure
}

async function stageBridgeStaticSite(
  db: Kysely<DB>,
  workspaceId: string,
  shareableId: string,
  files: readonly VerifiedBridgeFile[],
): Promise<
  | {
      kind: 'ok'
      prefix: string
      prepared: PreparedBridgeArtifact
    }
  | { kind: 'invalid-context' | 'payload-too-large' | 'upload-failed' }
> {
  if (files.length === 0 || files.length > STATIC_SITE_UPLOAD_LIMITS.files) {
    return { kind: 'invalid-context' }
  }
  const versionId = nanoid(16)
  const now = nowIso()
  const prefix = staticSiteR2Prefix(workspaceId, shareableId, versionId)
  const seen = new Set<string>()
  const validated: Array<{
    file: File
    path: string
    r2Key: string
    mimeType: string
    entrypointKind: 'html' | 'md' | null
  }> = []
  let total = 0
  for (const verified of files) {
    if (isIgnoredStaticSiteUploadPath(verified.path)) continue
    if (verified.file.size > STATIC_SITE_UPLOAD_LIMITS.fileBytes) {
      return { kind: 'payload-too-large' }
    }
    total += verified.file.size
    if (total > STATIC_SITE_UPLOAD_LIMITS.totalBytes) {
      return { kind: 'payload-too-large' }
    }
    const validation = validateBundlePath(verified.path)
    if (validation.kind === 'blocked') return { kind: 'invalid-context' }
    const path = normalizeBundlePath(verified.path)
    const key = path.toLowerCase()
    const depth = Math.max(path.split('/').filter(Boolean).length - 1, 0)
    if (
      path.length > STATIC_SITE_UPLOAD_LIMITS.pathChars ||
      depth > STATIC_SITE_UPLOAD_LIMITS.folderDepth ||
      seen.has(key)
    ) {
      return { kind: 'invalid-context' }
    }
    const mimeType = staticSiteMimeType(path)
    if (!mimeType) return { kind: 'invalid-context' }
    const r2Key = `${prefix}${path.slice(1)}`
    validated.push({
      file: verified.file,
      path,
      r2Key,
      mimeType,
      entrypointKind: staticSiteEntrypointKind(path),
    })
    seen.add(key)
  }
  const stagedWithBodies = await Promise.all(
    validated.map(async ({ file, path, r2Key, mimeType, entrypointKind }) => {
      const body = await file.arrayBuffer()
      return {
        body,
        entrypointKind,
        row: {
          id: nanoid(16),
          version_id: versionId,
          path,
          r2_key: r2Key,
          mime_type: mimeType,
          size_bytes: file.size,
          sha256: await computeFileSha256(body),
          scan_flags: null,
          created_at: now,
        },
      }
    }),
  )
  const staged = stagedWithBodies.map(({ row }) => row)
  const entrypointFile =
    stagedWithBodies.find(
      ({ row }) => row.path.toLowerCase() === '/index.html',
    ) ?? stagedWithBodies.find(({ entrypointKind }) => entrypointKind !== null)
  const entrypoint =
    entrypointFile?.entrypointKind === null || entrypointFile === undefined
      ? null
      : {
          path: entrypointFile.row.path,
          r2Key: entrypointFile.row.r2_key,
          body: entrypointFile.body,
          kind: entrypointFile.entrypointKind,
        }
  if (!entrypoint) return { kind: 'invalid-context' }
  const reserved = await reserveQuota(db, workspaceId, total, now)
  if (reserved !== 'ok') return { kind: 'upload-failed' }
  const writes = await Promise.allSettled(
    stagedWithBodies.map(({ body, row }) =>
      putArtifact(env.BUCKET, row.r2_key, body, {
        contentType: row.mime_type,
      }),
    ),
  )
  if (writes.some((write) => write.status === 'rejected')) {
    await Promise.all([
      deleteArtifactsByPrefix(env.BUCKET, prefix).catch(() => undefined),
      releaseQuota(db, workspaceId, total, now),
    ])
    return { kind: 'upload-failed' }
  }
  const bundleSha = await computeFileSha256(
    new TextEncoder().encode(
      staged
        .map((row) => `${row.path}\0${row.size_bytes}\0${row.sha256}`)
        .sort()
        .join('\n'),
    ).buffer,
  )
  return {
    kind: 'ok',
    prefix,
    prepared: {
      versionId,
      now,
      sha256: bundleSha,
      sizeBytes: total,
      artifactKind: 'static_site',
      entrypointPath: entrypoint.path,
      r2Key: entrypoint.r2Key,
      derivedTitle: extractTitleFromBytes(entrypoint.body, entrypoint.kind, {
        shareableId,
        fileName: entrypoint.path,
      }),
      fallbackToIndex: entrypoint.kind === 'html' ? 1 : 0,
      versionFiles: staged,
    },
  }
}

async function appendBridgeFile(
  target: BridgeTarget,
  addition: File,
): Promise<File | null> {
  const source = await fetchArtifactSourceBytes(target.currentR2Key)
  if (source.kind !== 'ok') return null
  let additionText: string
  try {
    additionText = new TextDecoder('utf-8', { fatal: true }).decode(
      await addition.arrayBuffer(),
    )
  } catch {
    return null
  }
  const sourceBytes = new Uint8Array(source.body)
  let insertAt = sourceBytes.byteLength
  if (target.artifactKind === 'html_page') {
    let text: string
    try {
      text = new TextDecoder('utf-8', {
        fatal: true,
        ignoreBOM: true,
      }).decode(sourceBytes)
    } catch {
      return null
    }
    const match = /<\/body\s*>/giu
    let found: RegExpExecArray | null
    let finalMatchIndex: number | null = null
    while ((found = match.exec(text)) !== null) {
      finalMatchIndex = found.index
    }
    if (finalMatchIndex !== null) {
      insertAt = new TextEncoder().encode(
        text.slice(0, finalMatchIndex),
      ).byteLength
    }
  }
  return new File(
    [source.body.slice(0, insertAt), additionText, source.body.slice(insertAt)],
    target.name,
    {
      type:
        target.artifactKind === 'markdown_page' ? 'text/markdown' : 'text/html',
    },
  )
}

async function commitBridgeVersion(
  db: Kysely<DB>,
  input: {
    authority: BridgeAuthority
    context: TrustedBridgeContext
    intent: BridgeIntent
    binding: BoundBridgeRequest
    target: BridgeTarget
    leaseGeneration: string
    prepared: PreparedBridgeArtifact
  },
): Promise<boolean> {
  const operationId = nanoid()
  const versionInsert = guardedVersionInsert(db, input)
  const scope = sql<boolean>`${bridgeTargetScopeSql(input)} AND ${projectPlacementSql(
    {
      id: input.binding.authority.botUserId,
      workspaceId: input.authority.workspaceId,
    },
    sql.ref('shareables.container_id'),
    true,
  )}`
  const visibility = bridgeTargetVisibilitySql(input)
  const visibilityPredicate = visibilityChangePredicate(
    sql<boolean>`id = ${input.target.id}`,
    sql<boolean>`current_version_id = ${input.target.currentVersionId}`,
    scope,
    bridgeGrantAvailableForVisibilitySql(
      visibility,
      input.target.id,
      input.context.requester.verifiedEmail,
    ),
  )
  const visibilityEvent = visibilityChangedEvent(db, {
    actorUserId: input.binding.authority.botUserId,
    to: visibility,
    changedAt: input.prepared.now,
    predicate: visibilityPredicate,
  })
  const update = db
    .updateTable('shareables')
    .set({
      artifact_kind: input.prepared.artifactKind,
      derived_title: input.prepared.derivedTitle,
      ...(input.intent.title ? { title_override: input.intent.title } : {}),
      visibility,
      link_expires_at: null,
      current_version_id: input.prepared.versionId,
      updated_at: input.prepared.now,
    })
    .where(visibilityPredicate)
  const queries: Compilable<unknown>[] = [versionInsert]
  if (input.prepared.versionFiles?.length) {
    queries.push(
      ...chunkArray(
        input.prepared.versionFiles,
        VERSION_FILE_INSERT_CHUNK_SIZE,
      ).map((rows) => db.insertInto('version_files').values(rows)),
    )
  }
  queries.push(
    visibilityEvent.query,
    update,
    bridgeGrantQuery(db, {
      artifactId: input.target.id,
      email: input.context.requester.verifiedEmail,
      grantedAt: input.prepared.now,
      grantedBy: input.binding.authority.botUserId,
    }),
    db.insertInto('bridge_operations').values({
      id: operationId,
      bridge_authority_id: input.authority.bridgeAuthorityId,
      request_id: input.context.requestId,
      lease_generation: input.leaseGeneration,
      operation: input.intent.operation,
      requester_stable_id: input.context.requester.stableId,
      requester_verified_email: input.context.requester.verifiedEmail,
      requester_display_name: input.context.requester.displayName,
      artifact_id: input.target.id,
      version_id: input.prepared.versionId,
      created_at: input.prepared.now,
    }),
    versionPublishedEventQuery(db, { versionId: input.prepared.versionId }),
    db
      .updateTable('bridge_requests')
      .set({
        status: 'completed',
        result_artifact_id: input.target.id,
        result_version_id: input.prepared.versionId,
        updated_at: input.prepared.now,
      })
      .where('bridge_authority_id', '=', input.authority.bridgeAuthorityId)
      .where('request_id', '=', input.context.requestId)
      .where('status', '=', 'leased')
      .where('lease_generation', '=', input.leaseGeneration),
  )
  try {
    await runD1Batch(db, ...queries)
  } catch (error) {
    logErrorDiagnostic('bridge_version_commit_failed', error, {
      request_id: input.context.requestId,
      artifact_id: input.target.id,
    })
    return false
  }
  // The production D1 batch is atomic, and bridge_operations has a foreign key
  // to this version. A resolved batch therefore proves that the version exists;
  // a follow-up read must not turn a committed object into cleanup work.
  return true
}

function guardedVersionInsert(
  db: Kysely<DB>,
  input: {
    authority: BridgeAuthority
    context: TrustedBridgeContext
    intent: BridgeIntent
    binding: BoundBridgeRequest
    target: BridgeTarget
    leaseGeneration: string
    prepared: PreparedBridgeArtifact
  },
) {
  return db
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
      'created_at',
      'published_at',
    ])
    .expression((eb) =>
      eb
        .selectFrom('shareables as artifact')
        .innerJoin('bridge_requests as request', (join) =>
          join
            .on(
              'request.bridge_authority_id',
              '=',
              input.authority.bridgeAuthorityId,
            )
            .on('request.request_id', '=', input.context.requestId),
        )
        .select([
          eb.val(input.prepared.versionId).as('id'),
          eb.val(input.target.id).as('shareable_id'),
          eb.val(input.prepared.artifactKind).as('artifact_kind'),
          eb.val('published').as('status'),
          eb.val(input.prepared.entrypointPath).as('entrypoint_path'),
          eb.val(input.prepared.r2Key).as('r2_key'),
          eb.val(input.prepared.sizeBytes).as('size_bytes'),
          eb.val(input.prepared.sha256).as('sha256'),
          eb.val(input.prepared.fallbackToIndex ?? 0).as('fallback_to_index'),
          eb.val(input.binding.authority.botUserId).as('created_by_id'),
          eb.val(input.prepared.now).as('created_at'),
          eb.val(input.prepared.now).as('published_at'),
        ])
        .where('artifact.id', '=', input.target.id)
        .where(
          'artifact.current_version_id',
          '=',
          input.target.currentVersionId,
        )
        .where('request.status', '=', 'leased')
        .where('request.lease_generation', '=', input.leaseGeneration)
        .where(
          bridgeGrantAvailableForVisibilitySql(
            bridgeTargetVisibilitySql(input, 'artifact'),
            input.target.id,
            input.context.requester.verifiedEmail,
          ),
        )
        .where(bridgeTargetScopeSql(input, 'artifact'))
        .where(
          projectPlacementSql(
            {
              id: input.binding.authority.botUserId,
              workspaceId: input.authority.workspaceId,
            },
            sql.ref('artifact.container_id'),
            true,
          ),
        ),
    )
}
