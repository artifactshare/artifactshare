import { setBridgeVisibility } from './bridge-visibility.server'
import {
  publishBridgeFileVersion,
  publishBridgeStaticSite,
} from './bridge-version-publish.server'

import { publishBridgeFile } from './bridge-artifact-publish.server'
import {
  type BridgeAuthority,
  type ExecuteBridgeRequestResult,
} from './bridge-publish-support.server'

import {
  acquireRequestLease,
  releaseRequestLease,
  readBridgeResult,
} from './bridge-request-lease.server'
import { type Kysely } from 'kysely'
import { computeTextSha256 } from '~/lib/sha256'
import { ARTIFACT_UPLOAD_LIMITS } from '~/lib/product-contracts'
import type { DB } from '~/types/db'
import { bindTrustedBridgeRequest } from './bridge-conversation-binding.server'
import {
  parseBridgeIntent,
  parseTrustedBridgeContext,
  type BridgeIntent,
  type TrustedBridgeContext,
} from './bridge-request-validation.server'
import type {
  BridgePublishUser,
  VerifiedBridgeFile,
} from './bridge-publish-types.server'

export async function executeBridgePublishIntent(input: {
  db: Kysely<DB>
  authority: BridgeAuthority
  user: BridgePublishUser
  idempotencyKey: string
  metadata: unknown
  files: readonly File[]
  origin: string
  now: Date
}): Promise<ExecuteBridgeRequestResult> {
  const { db, authority, user, idempotencyKey, metadata, files, origin, now } =
    input
  const contextResult = parseTrustedBridgeContext(metadata, authority, now)
  if (
    contextResult.kind !== 'ok' ||
    contextResult.context.requestId !== idempotencyKey
  ) {
    return { kind: 'invalid-context' }
  }
  const context: TrustedBridgeContext = {
    ...contextResult.context,
    requestId: idempotencyKey,
  }

  const bound = await bindTrustedBridgeRequest(db, authority, context)
  if (bound.kind !== 'ok') return bound
  if (
    user.id !== bound.binding.authority.botUserId ||
    user.workspaceId !== bound.binding.authority.workspaceId
  ) {
    return { kind: 'unsupported-authority' }
  }

  const intentResult = parseBridgeIntent(metadata)
  if (intentResult.kind !== 'ok') return intentResult
  const intent = intentResult.intent
  const ownedFiles = await verifyMultipartFiles(intent, files)
  if (ownedFiles.kind !== 'ok') return ownedFiles

  const digest = await computeTextSha256(
    JSON.stringify({
      operation: intent.operation,
      requestedAudience: intent.requestedAudience,
      targetArtifactId: intent.targetArtifactId,
      title: intent.title,
      contentKind: intent.contentKind,
      files: intent.files,
    }),
  )
  const lease = await acquireRequestLease(db, {
    authorityId: authority.bridgeAuthorityId,
    requestId: context.requestId,
    digest,
    now,
  })
  if (lease.kind === 'completed') {
    const replay = await readBridgeResult(db, {
      authorityId: authority.bridgeAuthorityId,
      requestId: context.requestId,
      requesterEmail: context.requester.verifiedEmail,
      origin,
      replayed: true,
    })
    if (!replay) return { kind: 'forbidden-target' }
    if (
      intent.requestedAudience === 'private' &&
      replay.result.visibility !== 'private'
    ) {
      return { kind: 'forbidden-target' }
    }
    return replay
  }
  if (lease.kind !== 'acquired') return lease

  let execution: ExecuteBridgeRequestResult
  if (intent.operation === 'set_visibility') {
    execution = await setBridgeVisibility(
      db,
      authority,
      context,
      intent,
      bound.binding,
      lease.generation,
      origin,
    )
  } else if (intent.contentKind === 'static_site') {
    execution =
      intent.operation === 'publish' || intent.operation === 'update'
        ? await publishBridgeStaticSite(
            db,
            authority,
            context,
            intent,
            bound.binding,
            lease.generation,
            ownedFiles.files,
            origin,
          )
        : { kind: 'forbidden-target' }
  } else if (intent.contentKind !== 'file' || ownedFiles.files.length !== 1) {
    execution = { kind: 'forbidden-target' }
  } else if (intent.operation === 'publish') {
    execution = await publishBridgeFile(
      db,
      authority,
      context,
      intent,
      bound.binding,
      lease.generation,
      ownedFiles.files[0]!,
      origin,
    )
  } else {
    execution = await publishBridgeFileVersion(
      db,
      authority,
      context,
      intent,
      bound.binding,
      lease.generation,
      ownedFiles.files[0]!,
      origin,
    )
  }
  if (execution.kind !== 'ok') {
    await releaseRequestLease(db, {
      authorityId: authority.bridgeAuthorityId,
      requestId: context.requestId,
      generation: lease.generation,
    })
  }
  return execution
}
async function verifyMultipartFiles(
  intent: BridgeIntent,
  files: readonly File[],
): Promise<
  | { kind: 'ok'; files: VerifiedBridgeFile[] }
  | { kind: 'invalid-context' | 'payload-too-large' }
> {
  if (files.length !== intent.files.length) return { kind: 'invalid-context' }
  const owned: VerifiedBridgeFile[] = []
  let total = 0
  for (const [index, descriptor] of intent.files.entries()) {
    const file = files[index]
    if (
      !file ||
      file.size !== descriptor.size ||
      file.type.toLowerCase() !== descriptor.mediaType.toLowerCase()
    ) {
      return { kind: 'invalid-context' }
    }
    total += file.size
    if (total > ARTIFACT_UPLOAD_LIMITS.totalBytes) {
      return { kind: 'payload-too-large' }
    }
    if ((await fileSha256Hex(file)) !== descriptor.sha256) {
      return { kind: 'invalid-context' }
    }
    owned.push({ file, path: descriptor.path, mediaType: descriptor.mediaType })
  }
  return { kind: 'ok', files: owned }
}

async function fileSha256Hex(file: File): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', await file.arrayBuffer())
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}
