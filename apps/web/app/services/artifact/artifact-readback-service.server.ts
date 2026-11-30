import { loadArtifactVersionSummaries } from './artifact-version-summary.server'
import type { ArtifactGetResponse } from '@artifactshare/contract'
import { selectArtifactVersion } from './artifact-version-selection.server'
import type { PublisherArtifactReadResponse } from '@artifactshare/contract'
import type { Kysely } from 'kysely'
import { displayTitle } from '~/lib/display-title'
import type { Visibility } from '~/lib/shareable-types'
import type { ArtifactKind } from '~/lib/shareable-types'
import type { SessionUser } from '~/lib/user'
import {
  capSource,
  shareUrl,
  singleFileFormat,
  toAgentCommentThread,
  type ArtifactSourceFormat,
} from '~/services/artifact/artifact-readback.server'
import { COMMENT_THREAD_LIST_LIMIT } from '~/services/comment/comments.server'
import { loadCommentAccess } from '~/services/comment/comment-access.server'
import { loadCommentThreads } from '~/services/comment/comment-threads.server'
import { fetchArtifactSource } from '~/services/content.server'
import { listArtifactVersions } from '~/services/artifact/artifact-versions.server'
import { listOwnedArtifactVersions } from '~/services/owned-shareables.server'
import type { DB } from '~/types/db'
import type { AgentReadAuthorization } from '~/modules/access'
import {
  loadPublisherArtifact,
  type PublisherAuthority,
} from '~/modules/access'

export type ArtifactReadbackInclude = 'versions' | 'comments'

export type ArtifactReadbackResult =
  | { kind: 'ok'; data: ArtifactReadbackData }
  | { kind: 'version-removed' }
  | { kind: 'not-found' }
  | { kind: 'unsupported-kind'; artifactKind: string }
  | { kind: 'source-unavailable' }

type ArtifactReadbackData = {
  title: string
  visibility: Visibility
  id: string
  share_url: string
  version_id: string
  format: ArtifactSourceFormat
  content: string
  size_bytes: number
  truncated: boolean
  next_offset: number | null
  link_expires_at: string | null
  project_id: string | null
  versions?: Array<{
    label?: string
    version_id: string
    status: string
    size_bytes: number
    created_at: string
    published_at: string | null
    is_current: boolean
    creator: {
      kind: 'human' | 'agent'
      name: string
      email: string | null
      agent_profile_id: string | null
    } | null
  }>
  versions_has_more?: boolean
  comments?: ReturnType<typeof toAgentCommentThread>[]
  comments_has_more?: boolean
}

export async function getArtifactReadback(
  db: Kysely<DB>,
  user: SessionUser,
  args: {
    id: string
    baseUrl: string
    version_id?: string
    offset?: number
    include?: ArtifactReadbackInclude[]
    includeSharedVersions?: boolean
    agentReadAuthorization?: AgentReadAuthorization
  },
): Promise<ArtifactReadbackResult> {
  const access = await loadCommentAccess(
    db,
    user,
    args.id,
    args.agentReadAuthorization,
  )
  if (!access) return { kind: 'not-found' }

  return readArtifactWithAccess(db, user, args, access)
}

async function readArtifactWithAccess(
  db: Kysely<DB>,
  user: SessionUser,
  args: Parameters<typeof getArtifactReadback>[2],
  access: NonNullable<Awaited<ReturnType<typeof loadCommentAccess>>>,
): Promise<ArtifactReadbackResult> {
  let format = singleFileFormat(access.artifactKind as ArtifactKind)
  if (!format) {
    return { kind: 'unsupported-kind', artifactKind: access.artifactKind }
  }
  let versionId = access.currentVersionId
  let r2Key = access.r2Key
  if (args.version_id !== undefined) {
    const selected = await selectArtifactVersion(db, args.id, args.version_id)
    if (selected.kind !== 'ok') return selected
    versionId = selected.version.id
    r2Key = selected.version.r2_key
    format = singleFileFormat(selected.version.artifact_kind as ArtifactKind)
    if (!format)
      return {
        kind: 'unsupported-kind',
        artifactKind: selected.version.artifact_kind,
      }
  }
  if (!versionId || !r2Key) {
    return { kind: 'source-unavailable' }
  }

  const fetched = await fetchArtifactSource(r2Key)
  if (fetched.kind !== 'ok') return { kind: 'source-unavailable' }

  const { content, truncated, nextOffset } = capSource(
    fetched.body,
    args.offset ?? 0,
  )
  const data: ArtifactReadbackData = {
    id: args.id,
    title: access.title,
    visibility: access.visibility,
    share_url: shareUrl(args.baseUrl, args.id, access.visibility),
    version_id: versionId,
    format,
    content,
    size_bytes: fetched.sizeBytes,
    truncated,
    next_offset: nextOffset,
    link_expires_at: access.linkExpiresAt,
    project_id: access.projectId ?? null,
  }

  const include = new Set(args.include ?? [])
  const isOwner = access.isOwner
  await Promise.all([
    (async () => {
      if (!include.has('versions') || (!isOwner && !args.includeSharedVersions))
        return
      const viewerWorkspaceId =
        args.agentReadAuthorization?.viewerWorkspaceId ?? user.workspaceId
      const maySeeEmail = access.workspaceId === viewerWorkspaceId
      const history = isOwner
        ? await listOwnedArtifactVersions(db, user, args.id)
        : await listArtifactVersions(
            db,
            args.id,
            access.currentVersionId,
            undefined,
            false,
            { maySeeEmail },
          )
      data.versions = (history?.versions ?? []).map((version) => ({
        version_id: version.versionId,
        ...(version.label != null ? { label: version.label } : {}),
        status: version.status,
        size_bytes: version.sizeBytes,
        created_at: version.createdAt,
        published_at: version.publishedAt,
        is_current: version.isCurrent,
        creator: version.creator
          ? {
              kind: version.creator.kind,
              name: version.creator.name,
              email: maySeeEmail ? version.creator.email : null,
              agent_profile_id: version.creator.agentProfileId,
            }
          : null,
      }))
      data.versions_has_more = history?.hasMore ?? false
    })(),
    (async () => {
      if (!include.has('comments')) return
      const threads = await loadCommentThreads(db, access, user)
      data.comments = threads.map(toAgentCommentThread)
      data.comments_has_more = threads.length >= COMMENT_THREAD_LIST_LIMIT
    })(),
  ])

  return { kind: 'ok', data }
}

export async function getPublisherArtifactReadback(
  db: Kysely<DB>,
  user: SessionUser,
  authority: PublisherAuthority,
  args: { id: string; baseUrl: string; offset?: number },
): Promise<
  | { kind: 'ok'; data: PublisherArtifactReadResponse }
  | { kind: 'not-found' }
  | { kind: 'unsupported-kind'; artifactKind: string }
  | { kind: 'source-unavailable' }
  | { kind: 'invalid-offset' }
> {
  const row = await loadPublisherArtifact(db, user.id, authority, args.id)
  if (!row) return { kind: 'not-found' }
  if (!row.current_version_id) return { kind: 'source-unavailable' }
  const metadata = {
    id: row.id,
    title: displayTitle({
      name: row.name,
      derivedTitle: row.derived_title,
      titleOverride: row.title_override,
    }),
    share_url: shareUrl(args.baseUrl, row.id, row.visibility),
    version_id: row.current_version_id,
    visibility: row.visibility,
    project_id: row.container_id,
    link_expires_at: row.link_expires_at,
  }
  if (row.artifact_kind === 'static_site') {
    if (args.offset !== undefined) return { kind: 'invalid-offset' }
    return {
      kind: 'ok',
      data: {
        ...metadata,
        artifact_kind: 'static_site',
        retain_versions: row.retain_versions,
      },
    }
  }
  const format = singleFileFormat(row.artifact_kind)
  if (!format)
    return { kind: 'unsupported-kind', artifactKind: row.artifact_kind }
  if (!row.r2_key) return { kind: 'source-unavailable' }
  const source = await fetchArtifactSource(row.r2_key)
  if (source.kind !== 'ok') return { kind: 'source-unavailable' }
  const capped = capSource(source.body, args.offset ?? 0)
  return {
    kind: 'ok',
    data: {
      ...metadata,
      format,
      content: capped.content,
      truncated: capped.truncated,
      next_offset: capped.nextOffset,
      size_bytes: source.sizeBytes,
    },
  }
}

export async function getCliArtifactReadback(
  db: Kysely<DB>,
  user: SessionUser,
  args: Parameters<typeof getArtifactReadback>[2] & {
    allowStaticMetadata?: boolean
  },
): Promise<
  | Exclude<ArtifactReadbackResult, { kind: 'ok' }>
  | { kind: 'invalid-offset' }
  | { kind: 'ok'; data: ArtifactGetResponse }
> {
  const access = await loadCommentAccess(
    db,
    user,
    args.id,
    args.agentReadAuthorization,
  )
  if (!access) return { kind: 'not-found' }
  if (access.artifactKind !== 'static_site') {
    const result = await readArtifactWithAccess(db, user, args, access)
    if (result.kind !== 'ok') return result
    const summaries = await loadArtifactVersionSummaries(db, [
      access.versionSummarySource,
    ])
    return { kind: 'ok', data: { ...result.data, ...summaries.get(args.id)! } }
  }
  if (
    !args.allowStaticMetadata ||
    args.version_id !== undefined ||
    args.include?.length
  )
    return { kind: 'unsupported-kind', artifactKind: access.artifactKind }
  if (args.offset !== undefined) return { kind: 'invalid-offset' }
  if (!access.currentVersionId) return { kind: 'source-unavailable' }
  const summaries = await loadArtifactVersionSummaries(db, [
    access.versionSummarySource,
  ])
  return {
    kind: 'ok',
    data: {
      ...summaries.get(args.id)!,
      id: args.id,
      title: access.title,
      visibility: access.visibility,
      artifact_kind: 'static_site',
      share_url: shareUrl(args.baseUrl, args.id, access.visibility),
      version_id: access.currentVersionId,
      project_id: access.projectId ?? null,
      link_expires_at: access.linkExpiresAt,
    },
  }
}
