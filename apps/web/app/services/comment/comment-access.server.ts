import type { Visibility } from '~/lib/shareable-types'
import type { VersionSummaryArtifact } from '../artifact/artifact-version-summary.server'
import type { Kysely } from 'kysely'
import type { DB } from '~/types/db'
import type { SessionUser } from '~/lib/user'
import {
  type AgentReadAuthorization,
  openShareable,
  isWorkspaceAccessRevoked,
  isTeamWorkspaceAdmin,
} from '~/modules/access'
import { nowIso } from '~/lib/datetime'
import { displayTitle } from '~/lib/display-title'

export interface CommentAccess {
  shareableId: string
  workspaceId: string
  ownerUserId: string
  visibility: Visibility
  linkExpiresAt: string | null
  currentVersionId: string | null
  artifactKind: string
  entrypointPath: string | null
  r2Key: string | null
  isOwner: boolean
  isTeamWorkspaceAdmin: boolean
  projectId?: string | null
}

export interface VerifiedCommentShareable {
  id: string
  workspaceId: string
  ownerUserId: string
  visibility: Visibility
  linkExpiresAt?: string | null
  currentVersionId: string | null
  artifactKind: string
  entrypointPath: string | null
  r2Key: string | null
}

export interface ShareableViewAccess {
  title: string
  id: string
  workspaceId: string
  ownerUserId: string
  visibility: Visibility
  linkExpiresAt: string | null
  currentVersionId: string | null
  artifactKind: string
  entrypointPath: string | null
  r2Key: string
  containerId: string | null
  projectContainerKind: string | null
  versionSummarySource: VersionSummaryArtifact
}

export async function loadShareableViewAccess(
  db: Kysely<DB>,
  user: SessionUser,
  shareableId: string,
  agentReadAuthorization?: AgentReadAuthorization,
): Promise<ShareableViewAccess | null> {
  const opened = await openShareable(
    db,
    { shareableId, viewerUserId: user.id, now: nowIso() },
    (shareable) =>
      shareable
        .leftJoin('versions', 'versions.id', 'shareables.current_version_id')
        .leftJoin(
          'artifact_containers as project_container',
          'project_container.id',
          'shareables.container_id',
        )
        .select([
          'shareables.id',
          'shareables.workspace_id',
          'shareables.owner_user_id',
          'shareables.name',
          'shareables.derived_title',
          'shareables.title_override',
          'shareables.visibility',
          'shareables.link_expires_at',
          'shareables.artifact_kind',
          'shareables.retain_versions',
          'shareables.container_id',
          'shareables.current_version_id',
          'project_container.kind as project_container_kind',
          'versions.r2_key',
          'versions.artifact_kind as version_artifact_kind',
          'versions.entrypoint_path',
        ]),
  )
  if (opened.kind === 'not-found' || !opened.shareable.r2_key) return null
  const shareable = opened.shareable
  const r2Key = opened.shareable.r2_key
  const authorizedByAgent =
    agentReadAuthorization?.kind === 'agent-read' &&
    agentReadAuthorization.artifactId === shareable.id &&
    agentReadAuthorization.viewerUserId === user.id &&
    agentReadAuthorization.viewerWorkspaceId === shareable.workspace_id
  if (!authorizedByAgent && opened.kind !== 'open') return null

  return {
    id: shareable.id,
    workspaceId: shareable.workspace_id,
    title: displayTitle({
      name: shareable.name,
      derivedTitle: shareable.derived_title,
      titleOverride: shareable.title_override,
    }),
    ownerUserId: shareable.owner_user_id,
    visibility: shareable.visibility,
    linkExpiresAt: shareable.link_expires_at,
    currentVersionId: shareable.current_version_id,
    artifactKind: shareable.version_artifact_kind ?? shareable.artifact_kind,
    entrypointPath: shareable.entrypoint_path,
    r2Key,
    containerId: shareable.container_id,
    projectContainerKind: shareable.project_container_kind,
    versionSummarySource: {
      id: shareable.id,
      artifact_kind: shareable.artifact_kind,
      retain_versions: shareable.retain_versions,
    },
  }
}

export async function loadCommentAccess(
  db: Kysely<DB>,
  user: SessionUser,
  shareableId: string,
  agentReadAuthorization?: AgentReadAuthorization,
): Promise<
  | (CommentAccess & {
      title: string
      versionSummarySource: VersionSummaryArtifact
    })
  | null
> {
  const shareable = await loadShareableViewAccess(
    db,
    user,
    shareableId,
    agentReadAuthorization,
  )
  if (!shareable) return null

  const authorizationUser = agentReadAuthorization
    ? { ...user, workspaceId: agentReadAuthorization.viewerWorkspaceId }
    : user
  const access = await commentAccessFromVerifiedShareable(
    db,
    authorizationUser,
    {
      id: shareable.id,
      workspaceId: shareable.workspaceId,
      ownerUserId: shareable.ownerUserId,
      visibility: shareable.visibility,
      linkExpiresAt: shareable.linkExpiresAt,
      currentVersionId: shareable.currentVersionId,
      artifactKind: shareable.artifactKind,
      entrypointPath: shareable.entrypointPath,
      r2Key: shareable.r2Key,
    },
  )
  return {
    ...access,
    title: shareable.title,
    projectId:
      shareable.projectContainerKind === 'project'
        ? shareable.containerId
        : null,
    versionSummarySource: shareable.versionSummarySource,
  }
}

export async function commentAccessFromVerifiedShareable(
  db: Kysely<DB>,
  user: SessionUser,
  shareable: VerifiedCommentShareable,
): Promise<CommentAccess> {
  const [workspaceAccessRevoked, teamWorkspaceAdmin] = await Promise.all([
    shareable.ownerUserId === user.id
      ? isWorkspaceAccessRevoked(db, shareable.workspaceId, user.id)
      : false,
    isTeamWorkspaceAdmin(db, user, shareable.workspaceId),
  ])
  return {
    shareableId: shareable.id,
    workspaceId: shareable.workspaceId,
    ownerUserId: shareable.ownerUserId,
    visibility: shareable.visibility,
    linkExpiresAt: shareable.linkExpiresAt ?? null,
    currentVersionId: shareable.currentVersionId,
    artifactKind: shareable.artifactKind,
    entrypointPath: shareable.entrypointPath,
    r2Key: shareable.r2Key,
    isOwner: shareable.ownerUserId === user.id && !workspaceAccessRevoked,
    isTeamWorkspaceAdmin: teamWorkspaceAdmin,
  }
}
