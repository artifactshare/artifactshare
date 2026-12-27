import { env } from 'cloudflare:workers'
import type { Kysely } from 'kysely'
import type { ArtifactKind } from '~/lib/shareable-types'
import type { SessionUser } from '~/lib/user'
import { PDF_MIME_TYPE, VIDEO_MIME_TYPE } from '~/lib/artifact-type'
import { isProduction, shareableUrl, devAppPort } from '~/lib/hosts'
import { singleFileFormat } from '~/services/artifact/artifact-readback.server'
import { loadCommentAccess } from '~/modules/comment'
import { skillScriptWithheld } from '~/services/skill/skill-read.server'
import { getArtifact, type StoredArtifact } from '~/services/storage.server'
import type { DB } from '~/types/db'
import {
  type AgentReadAuthorization,
  publisherArtifacts,
  loadPublisherArtifact,
  type PublisherAuthority,
} from '~/modules/access'

export type CliDownloadManifestResult =
  | { kind: 'ok'; data: CliDownloadManifest }
  | { kind: 'not-found' }
  | { kind: 'unsupported-kind'; artifactKind: string }
  | { kind: 'source-unavailable' }

export type CliDownloadFileResult =
  | { kind: 'ok'; file: CliDownloadFile; object: StoredArtifact }
  | { kind: 'not-found' }
  | { kind: 'unsupported-kind'; artifactKind: string }
  | { kind: 'source-unavailable' }

type CliDownloadFile = {
  path: string
  size_bytes: number
  content_type: string
  sha256: string
}

type CliDownloadManifest = {
  id: string
  share_url: string
  version_id: string
  artifact_kind: string
  files: CliDownloadFile[]
  total_size_bytes: number
  project_id: string | null
}

const SINGLE_FILE_DOWNLOAD_KINDS = [
  'html_page',
  'markdown_page',
  'pdf',
  'video',
] as const satisfies readonly ArtifactKind[]

function isSingleFileDownload(artifactKind: string): boolean {
  return (
    singleFileFormat(artifactKind as ArtifactKind) !== null ||
    artifactKind === 'pdf' ||
    artifactKind === 'video'
  )
}

export async function getCliDownloadManifest(
  db: Kysely<DB>,
  user: SessionUser,
  args: {
    id: string
    baseUrl: string
    agentReadAuthorization?: AgentReadAuthorization
    publisherAuthority?: PublisherAuthority
  },
): Promise<CliDownloadManifestResult> {
  const publisherRow = args.publisherAuthority
    ? await loadPublisherArtifact(db, user.id, args.publisherAuthority, args.id)
    : null
  const access = args.publisherAuthority
    ? publisherRow
      ? {
          currentVersionId: publisherRow.current_version_id,
          projectId: publisherRow.container_id,
          artifactKind: publisherRow.artifact_kind,
          r2Key: publisherRow.r2_key,
          visibility: publisherRow.visibility,
          entrypointPath: null,
        }
      : null
    : await loadCommentAccess(db, user, args.id, args.agentReadAuthorization)
  if (!access?.currentVersionId) return { kind: 'not-found' }
  const projectId = access.projectId ?? null

  if (isSingleFileDownload(access.artifactKind)) {
    if (!access.r2Key) return { kind: 'source-unavailable' }
    const metadata = await loadSingleFileVersionMetadata(
      db,
      access.currentVersionId,
    )
    if (!metadata) return { kind: 'source-unavailable' }
    const file = {
      path: singleFileDownloadPath(access.artifactKind, access.entrypointPath),
      size_bytes: metadata.sizeBytes,
      content_type: singleFileContentType(access.artifactKind),
      sha256: metadata.sha256,
    }
    const files = [
      file,
      ...(await loadVersionFiles(db, access.currentVersionId)),
    ]
    return {
      kind: 'ok',
      data: {
        id: args.id,
        share_url: shareUrl(args.baseUrl, args.id, access.visibility),
        version_id: access.currentVersionId,
        artifact_kind: access.artifactKind,
        files,
        total_size_bytes: files.reduce((sum, item) => sum + item.size_bytes, 0),
        project_id: projectId,
      },
    }
  }

  if (access.artifactKind !== 'static_site') {
    return { kind: 'unsupported-kind', artifactKind: access.artifactKind }
  }

  const stored = await loadVersionFiles(db, access.currentVersionId)
  if (stored.length === 0) return { kind: 'source-unavailable' }
  const withheld =
    'versionSummarySource' in access
      ? skillScriptWithheld(user, {
          kind: access.versionSummarySource.artifact_kind,
          workspaceId: access.workspaceId,
        })
      : () => false
  const files = stored.filter((file) => !withheld(file.path))

  return {
    kind: 'ok',
    data: {
      id: args.id,
      share_url: shareUrl(args.baseUrl, args.id, access.visibility),
      version_id: access.currentVersionId,
      artifact_kind: access.artifactKind,
      files,
      total_size_bytes: files.reduce((sum, file) => sum + file.size_bytes, 0),
      project_id: projectId,
    },
  }
}

export async function getCliDownloadFile(
  db: Kysely<DB>,
  user: SessionUser,
  args: {
    id: string
    path: string
    agentReadAuthorization?: AgentReadAuthorization
  },
): Promise<CliDownloadFileResult> {
  const access = await loadCommentAccess(
    db,
    user,
    args.id,
    args.agentReadAuthorization,
  )
  if (!access?.currentVersionId) return { kind: 'not-found' }

  if (isSingleFileDownload(access.artifactKind)) {
    const filePath = singleFileDownloadPath(
      access.artifactKind,
      access.entrypointPath,
    )
    if (args.path !== filePath)
      return access.artifactKind === 'markdown_page'
        ? await loadVersionFile(db, access.currentVersionId, args.path)
        : { kind: 'not-found' }
    if (!access.r2Key) return { kind: 'not-found' }
    const object = await getArtifact(env.BUCKET, access.r2Key)
    if (!object) return { kind: 'source-unavailable' }
    const metadata = await loadSingleFileVersionMetadata(
      db,
      access.currentVersionId,
    )
    if (!metadata) return { kind: 'source-unavailable' }
    return {
      kind: 'ok',
      file: {
        path: filePath,
        size_bytes: metadata.sizeBytes,
        content_type: singleFileContentType(access.artifactKind),
        sha256: metadata.sha256,
      },
      object,
    }
  }

  if (access.artifactKind !== 'static_site') {
    return { kind: 'unsupported-kind', artifactKind: access.artifactKind }
  }

  const withheld = skillScriptWithheld(user, {
    kind: access.versionSummarySource.artifact_kind,
    workspaceId: access.workspaceId,
  })
  if (withheld(args.path)) return { kind: 'not-found' }
  return await loadVersionFile(db, access.currentVersionId, args.path)
}

async function loadVersionFiles(
  db: Kysely<DB>,
  versionId: string,
): Promise<CliDownloadFile[]> {
  return await db
    .selectFrom('version_files')
    .select(['path', 'size_bytes', 'mime_type as content_type', 'sha256'])
    .where('version_id', '=', versionId)
    .orderBy('path')
    .execute()
}

async function loadVersionFile(
  db: Kysely<DB>,
  versionId: string,
  path: string,
): Promise<CliDownloadFileResult> {
  const stored = await db
    .selectFrom('version_files')
    .select([
      'path',
      'r2_key',
      'size_bytes',
      'mime_type as content_type',
      'sha256',
    ])
    .where('version_id', '=', versionId)
    .where('path', '=', path)
    .executeTakeFirst()
  if (!stored) return { kind: 'not-found' }
  const { r2_key: r2Key, ...file } = stored
  const object = await getArtifact(env.BUCKET, r2Key)
  return object ? { kind: 'ok', file, object } : { kind: 'source-unavailable' }
}

function singleFileDownloadPath(
  artifactKind: string,
  entrypointPath: string | null,
): string {
  if (entrypointPath?.startsWith('/')) return entrypointPath
  if (entrypointPath) return `/${entrypointPath}`
  if (artifactKind === 'markdown_page') return '/index.md'
  if (artifactKind === 'pdf') return '/index.pdf'
  if (artifactKind === 'video') return '/index.mp4'
  return '/index.html'
}

async function loadSingleFileVersionMetadata(
  db: Kysely<DB>,
  versionId: string,
): Promise<{ sizeBytes: number; sha256: string } | null> {
  const row = await db
    .selectFrom('versions')
    .select(['size_bytes', 'sha256'])
    .where('id', '=', versionId)
    .executeTakeFirst()
  if (!row) return null
  return { sizeBytes: row.size_bytes, sha256: row.sha256 }
}

function singleFileContentType(artifactKind: string): string {
  if (artifactKind === 'pdf') return PDF_MIME_TYPE
  if (artifactKind === 'video') return VIDEO_MIME_TYPE
  return artifactKind === 'markdown_page'
    ? 'text/markdown; charset=utf-8'
    : 'text/html; charset=utf-8'
}

function shareUrl(baseUrl: string, id: string, visibility: string): string {
  return shareableUrl(
    baseUrl,
    id,
    visibility,
    isProduction(env),
    devAppPort(env),
  )
}

export async function getPublisherDownloadFile(
  db: Kysely<DB>,
  user: SessionUser,
  authority: PublisherAuthority,
  id: string,
): Promise<CliDownloadFileResult> {
  const row = await publisherArtifacts(db, user.id, authority)
    .innerJoin('versions', 'versions.id', 'shareables.current_version_id')
    .select([
      'versions.r2_key',
      'versions.size_bytes',
      'versions.sha256',
      'versions.entrypoint_path',
      'versions.artifact_kind',
    ])
    .where('shareables.id', '=', id)
    .where('versions.status', '=', 'published')
    .where('versions.artifact_kind', 'in', SINGLE_FILE_DOWNLOAD_KINDS)
    .executeTakeFirst()
  if (!row) return { kind: 'not-found' }
  if (!row.r2_key) return { kind: 'source-unavailable' }
  const object = await getArtifact(env.BUCKET, row.r2_key)
  if (!object) return { kind: 'source-unavailable' }
  return {
    kind: 'ok',
    object,
    file: {
      path: singleFileDownloadPath(row.artifact_kind, row.entrypoint_path),
      content_type: singleFileContentType(row.artifact_kind),
      size_bytes: row.size_bytes,
      sha256: row.sha256,
    },
  }
}
