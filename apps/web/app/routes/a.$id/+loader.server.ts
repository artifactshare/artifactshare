import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { hasExtraProtectedCurrentVersion } from '~/services/version-retention.server'
import {
  selectArtifactVersion,
  isRemovedArtifactVersion,
} from '~/services/artifact/artifact-version-selection.server'
import { env } from 'cloudflare:workers'
import { nanoid } from 'nanoid'
import { data } from 'react-router'
import { type VersionRow } from './+components/history-panel'
import type { BillingPlan } from '~/lib/billing-prices'
import { allowsHumanCliMutation } from '~/lib/cli-authority-policy'
import {
  detectArtifactType,
  type SingleFileArtifactType,
} from '~/lib/artifact-type'
import * as access from '~/modules/access'
import { type CommentThreadView } from '~/lib/comments'
import { isExternalAuthorEmail } from '~/lib/grant-emails'
import { lowerEmail } from '~/lib/grant-emails.server'
import { isProduction, linkViewerUrl, devAppPort } from '~/lib/hosts'
import { isPrefetchRequest } from '~/lib/prefetch-request.server'
import { anonymousLinkLowTrust } from '~/services/link/link-trust.server'
import {
  readArtifactText,
  type ArtifactText,
} from '~/services/artifact/artifact-text.server'
import { linkViewerHistoryUrl } from '~/lib/link-viewer-history'
import { signSandboxUrl } from '~/lib/sandbox-token'
import { normalizeEmailDomain } from '~/lib/workspace-domains'
import { normalizeWorkspaceLinkPolicy } from '~/lib/link-sharing-policy'
import {
  availableVisibilitiesFor,
  type EditableVisibility,
  type Visibility,
} from '~/lib/shareable-types'
import {
  getOwnerInitial,
  isOrgWorkspace,
  toUserInfo,
  type SessionUser,
  type UserInfo,
} from '~/lib/user'
import {
  ctxContext,
  getCliAuthority,
  linkDomainContext,
  userContext,
} from '~/middleware/context'
import { createDb, type Db } from '~/services/db.server'
import { commentAccessFromVerifiedShareable } from '~/services/comment/comment-access.server'
import {
  latestOtherCommentCreatedAt,
  loadCommentThreads,
} from '~/services/comment/comment-threads.server'
import { countShareableViewers } from '~/services/viewer/viewer-list.server'
import { getRequesterAccessRequestStatus } from '~/services/access-request/access-requests.server'
import { canUpdateShareableVersion } from '~/services/owned-shareables.server'
import {
  listGrants,
  type GrantEntry,
} from '~/services/shareable/shareable-sharing.server'
import {
  anonymousViewIdentifier,
  recordViewerRecency,
  recordViewAndNotifyViewCount,
} from '~/services/viewer/views.server'
import {
  logLinkAbuseSignalFailure,
  recordAnonymousViewSignalAndMaybeJudge,
} from '~/services/link/link-abuse-signals.server'
import { findWorkspaceIdByDomainClaim } from '~/services/workspace/workspace-domain-claims.server'
import { loadViewerRevisitContext } from '~/services/viewer/viewer-revisit.server'
import type { ViewerRevisitContext } from '~/lib/viewer-revisit'
import type { Route } from './+types/index'

export type ViewerArtifactText = ArtifactText & { truncated: boolean }

interface ArtifactSummary {
  entrypointPath?: string | null
  text?: ViewerArtifactText | null
  id: string
  storageKey: string
  name: string
  derivedTitle: string | null
  titleOverride: string | null
  description: string | null
  ownerId: string
  ownerEmail: string | null
  ownerName: string | null
  bridgeRequesterLabel: string | null
  ownerImage: string | null
  ownerInitial: string
  ownerIsExternal: boolean
  ownerKind: 'human' | 'bot'
  viewCount: number
  canReplaceFile: boolean
  canChangeVisibility: boolean
  canMove: boolean
  visibility: Visibility
  ogImageKey: string
  workspaceHd: string | null
  workspaceMsTenantId: string | null
  availableVisibilities: ReadonlyArray<EditableVisibility>
  currentVersionId: string | null
  displayedVersionId: string
  displayedVersionOrdinal: number
  isHistoricalVersion: boolean
  canChangeRetention?: boolean
  retainVersions?: number | null
  publisherManaged?: boolean
  extraProtectedCurrentVersion?: boolean
  versions: ReadonlyArray<VersionRow>
  hasDirectGrants?: boolean
  grants: ReadonlyArray<GrantEntry>
  comments: ReadonlyArray<CommentThreadView>
  revisitContext?: ViewerRevisitContext | null
  showViewerListMetaEntry?: boolean
  viewerListCount?: number
  defaultReturnTo: string
  projectId: string | null
  projectName: string | null
  linkExpiresAt: string | null
  linkExpired: boolean
  linkSuspended: boolean
  linkSuspendedReason: string | null
  canAppealLinkSuspension: boolean
  linkSharingAvailable: boolean
  linkExpiryDefaultDays: number | null
  linkExpiryMaxDays: number | null
  canReopenExpiredLink: boolean
}

export type LoaderData =
  | { kind: 'version-removed'; user: UserInfo | null; latestUrl: string }
  | {
      kind: 'preauth'
      artifact: {
        id: string
        name: string | null
        derivedTitle: string | null
        titleOverride: string | null
        description: string | null
      }
      canonicalUrl: string
    }
  | {
      kind: 'ok'
      user: UserInfo | null
      artifact: ArtifactSummary
      renderType: SingleFileArtifactType
      canTrackView: boolean
      sandboxUrl: string
      canonicalUrl: string
      appOrigin?: string
      linkSafety: { lowTrust: boolean } | null
    }
  | {
      kind: 'static_site'
      user: UserInfo | null
      artifact: ArtifactSummary
      canTrackView: boolean
      sandboxUrl: string
      bundlePaths: ReadonlyArray<string>
      fallbackToIndex: boolean
      canonicalUrl: string
      appOrigin?: string
      linkSafety: { lowTrust: boolean } | null
    }
  | {
      kind: 'denied-internal'
      user: UserInfo
      emailVerified: boolean
      requestStatus: 'pending' | 'approved' | 'rejected' | null
      artifact: {
        id: string
        storageKey: string
        name: string
        derivedTitle: string | null
        titleOverride: string | null
        visibility: Visibility
        ownerEmail: string | null
      }
    }
  | {
      kind: 'denied-external'
      user: UserInfo
      artifactId: string
      emailVerified: boolean
      requestStatus: 'pending' | 'approved' | 'rejected' | null
    }
  | { kind: 'source-missing'; user: UserInfo; artifact: { id: string } }
  | {
      kind: 'unavailable'
      user: UserInfo | null
      appOrigin?: string
      reason?: 'link-suspended'
    }
  | {
      kind: 'unsupported'
      user: UserInfo | null
      artifact: {
        id: string
        storageKey: string
        name: string
        derivedTitle: string | null
        titleOverride: string | null
        description: string | null
        canReplaceFile: boolean
        canChangeVisibility: boolean
        canMove: boolean
        visibility: Visibility
        ogImageKey: string
        ownerId: string
        ownerEmail: string | null
        ownerName: string | null
        ownerImage: string | null
        ownerInitial: string
        workspaceHd: string | null
        availableVisibilities: ReadonlyArray<EditableVisibility>
        currentVersionId: string | null
        displayedVersionId: string
        displayedVersionOrdinal: number
        isHistoricalVersion: boolean
        canChangeRetention?: boolean
        retainVersions?: number | null
        publisherManaged?: boolean
        extraProtectedCurrentVersion?: boolean
        versions: ReadonlyArray<VersionRow>
        hasDirectGrants?: boolean
        grants: ReadonlyArray<GrantEntry>
        comments: ReadonlyArray<CommentThreadView>
        defaultReturnTo: string
        viewCount: number
      }
    }

export async function loader({
  params,
  context,
  request,
}: Route.LoaderArgs): Promise<LoaderData> {
  const db = createDb()
  const linkDomain = context.get(linkDomainContext)
  if (linkDomain && params.id !== linkDomain.shareableId) {
    throw new Response('Not found', { status: 404 })
  }

  const user = linkDomain ? null : context.get(userContext)
  const accessNow = new Date().toISOString()
  const opened = await access.openShareable(
    db,
    { shareableId: params.id, viewerUserId: user?.id ?? null, now: accessNow },
    (shareable) =>
      shareable
        .innerJoin('users', 'users.id', 'shareables.owner_user_id')
        .leftJoin('versions', 'versions.id', 'shareables.current_version_id')
        .leftJoin(
          'artifact_containers as return_project',
          'return_project.id',
          'shareables.container_id',
        )
        .leftJoin(
          'workspaces as artifact_ws',
          'artifact_ws.id',
          'shareables.workspace_id',
        )
        .leftJoin(
          'users as container_creator',
          'container_creator.id',
          'return_project.created_by_id',
        )
        .select([
          'shareables.id',
          'shareables.workspace_id',
          'shareables.owner_user_id',
          'shareables.name',
          'shareables.artifact_kind',
          'shareables.derived_title',
          'shareables.title_override',
          'shareables.description',
          'shareables.visibility',
          'shareables.link_expires_at',
          'shareables.view_count',
          'shareables.updated_at',
          'shareables.current_version_id',
          'shareables.retain_versions',
          'shareables.created_by_publisher_client_id',
          'shareables.assigned_publisher_client_id',
          'shareables.container_id',
          'users.email as owner_email',
          'users.name as owner_name',
          'users.image as owner_image',
          'users.kind as owner_kind',
          'users.created_at as owner_created_at',
          'versions.r2_key',
          'versions.entrypoint_path',
          'versions.fallback_to_index',
          'versions.artifact_kind as version_artifact_kind',
          'versions.published_at as current_published_at',
          'return_project.id as return_project_id',
          'return_project.name as return_project_name',
          'return_project.workspace_id as return_project_workspace_id',
          'return_project.kind as return_project_kind',
          'return_project.base_visibility as return_project_base_visibility',
          'return_project.archived_at as return_project_archived_at',
          'artifact_ws.hd as artifact_workspace_hd',
          'artifact_ws.email_domain as artifact_workspace_email_domain',
          'artifact_ws.plan as artifact_workspace_plan',
          'artifact_ws.link_sharing_enabled as artifact_workspace_link_sharing_enabled',
          'artifact_ws.link_expiry_default_days as artifact_workspace_link_expiry_default_days',
          'artifact_ws.link_expiry_max_days as artifact_workspace_link_expiry_max_days',
          'container_creator.email as container_creator_email',
        ]),
  )
  if (opened.kind === 'not-found') {
    throw new Response('Not found', { status: 404 })
  }
  const shareable = opened.shareable
  const accessFacts = opened.facts

  const requestUrl = new URL(request.url)
  const requestedVersionId = linkDomain
    ? undefined
    : requestUrl.searchParams.get('version')?.trim()
  const canonicalUrl = linkDomain
    ? new URL(linkViewerUrl(isProduction(env), shareable.id, devAppPort(env)))
    : new URL(`/a/${shareable.id}`, request.url)
  if (requestedVersionId) {
    canonicalUrl.searchParams.set('version', requestedVersionId)
  }
  const canonicalUrlString = canonicalUrl.toString()

  if (!shareable.r2_key) {
    if (
      user &&
      shareable.owner_user_id === user.id &&
      !accessFacts.workspaceAccessRevoked
    ) {
      return forbidden({
        kind: 'source-missing',
        user: toUserInfo(user),
        artifact: { id: shareable.id },
      })
    }
    if (linkDomain) {
      return {
        kind: 'unavailable',
        user: null,
        appOrigin: env.BETTER_AUTH_URL,
      }
    }
    throw new Response('Not found', { status: 404 })
  }

  if (!user) {
    if (shareable.visibility === 'link') {
      return await buildLinkAnonymousResponse(
        db,
        { ...shareable, r2_key: shareable.r2_key! },
        request,
        context,
        linkViewerUrl(isProduction(env), shareable.id, devAppPort(env)),
        { redirectToLinkDomain: !linkDomain },
        opened,
      )
    }
    if (linkDomain) {
      return {
        kind: 'unavailable',
        user: null,
        appOrigin: env.BETTER_AUTH_URL,
      }
    }
    return {
      kind: 'preauth',
      artifact: {
        id: shareable.id,
        name: null,
        derivedTitle: null,
        titleOverride: null,
        description: null,
      },
      canonicalUrl: canonicalUrlString,
    }
  }

  const userInfo = toUserInfo(user)
  const linkPolicy = normalizeWorkspaceLinkPolicy({
    plan: shareable.artifact_workspace_plan,
    link_sharing_enabled: shareable.artifact_workspace_link_sharing_enabled,
    link_expiry_default_days:
      shareable.artifact_workspace_link_expiry_default_days,
    link_expiry_max_days: shareable.artifact_workspace_link_expiry_max_days,
  })
  const linkAccess =
    shareable.visibility === 'link'
      ? await access.checkAnonymousLinkAccess(db, shareable.id, accessNow)
      : null
  const availableVisibilities = availableVisibilitiesFor(
    isOrgWorkspace(user),
    shareable.return_project_kind === 'project' ? 'project' : 'inbox',
  )
  const storageKey = shareable.r2_key
  const artifactMimeType =
    shareable.version_artifact_kind === 'markdown_page'
      ? 'text/markdown'
      : 'text/html'
  const ownerManagementAccess =
    shareable.owner_user_id === user.id && !accessFacts.workspaceAccessRevoked

  const canManageRetention =
    ownerManagementAccess && allowsHumanCliMutation(getCliAuthority(context))

  if (opened.kind !== 'open') {
    return await deniedAudienceResponse(db, {
      user,
      userInfo,
      ownerManagementAccess,
      linkSuspended: linkAccess?.kind === 'suspended',
      artifact: {
        id: shareable.id,
        storageKey,
        workspaceId: shareable.workspace_id,
        name: shareable.name,
        derivedTitle: shareable.derived_title,
        titleOverride: shareable.title_override,
        visibility: shareable.visibility,
        ownerEmail: shareable.owner_email,
      },
    })
  }

  const selectedVersion = requestedVersionId
    ? await selectArtifactVersion(db, shareable.id, requestedVersionId)
    : null
  const displayedVersion = requestedVersionId
    ? selectedVersion?.kind === 'ok'
      ? selectedVersion.version
      : undefined
    : {
        id: shareable.current_version_id!,
        artifact_kind:
          shareable.version_artifact_kind ?? shareable.artifact_kind,
        entrypoint_path: shareable.entrypoint_path!,
        r2_key: shareable.r2_key!,
        fallback_to_index: shareable.fallback_to_index ?? 0,
      }
  if (!displayedVersion) {
    const removed = canManageRetention
      ? await removedVersionResponse(
          db,
          shareable.id,
          requestedVersionId,
          userInfo,
          `/a/${shareable.id}`,
        )
      : null
    if (removed) return removed
    throw new Response('Not found', { status: 404 })
  }
  const isHistoricalVersion =
    displayedVersion.id !== shareable.current_version_id

  const fileName = shareable.name
  const isOwner = ownerManagementAccess
  const isPrefetch = isPrefetchRequest(request)
  const canTrackView = !isPrefetch && !isHistoricalVersion
  const isStaticSite = displayedVersion.artifact_kind === 'static_site'
  const detectedRenderType = isStaticSite
    ? 'static_site'
    : displayedVersion.artifact_kind === 'markdown_page'
      ? 'md'
      : displayedVersion.artifact_kind === 'html_page'
        ? 'html'
        : displayedVersion.artifact_kind === 'pdf'
          ? 'pdf'
          : displayedVersion.artifact_kind === 'video'
            ? 'video'
            : detectArtifactType(artifactMimeType, fileName)
  const canReturnToProject =
    shareable.return_project_id !== null &&
    shareable.return_project_id === shareable.container_id &&
    shareable.return_project_workspace_id === user.workspaceId &&
    shareable.return_project_kind === 'project' &&
    shareable.return_project_archived_at === null
  const rendersCurrentVersion =
    Boolean(detectedRenderType) && !isHistoricalVersion
  const [
    historyRows,
    management,
    commentAccess,
    latestCommentCreatedAt,
    viewerListStats,
    bridgeAttribution,
    bundleFiles,
  ] = await Promise.all([
    loadHistoryVersions(
      db,
      shareable.id,
      shareable.current_version_id,
      displayedVersion.id,
      shareable.workspace_id === user.workspaceId,
    ),
    loadManagementCapabilities(db, {
      user,
      shareableId: shareable.id,
      isOwner,
      canManageRetention,
      retainVersions: shareable.retain_versions,
      publisherManaged:
        shareable.created_by_publisher_client_id != null ||
        shareable.assigned_publisher_client_id != null,
    }),
    commentAccessFromVerifiedShareable(db, user, {
      id: shareable.id,
      workspaceId: shareable.workspace_id,
      ownerUserId: shareable.owner_user_id,
      visibility: shareable.visibility,
      currentVersionId: shareable.current_version_id,
      artifactKind: shareable.version_artifact_kind ?? shareable.artifact_kind,
      entrypointPath: shareable.entrypoint_path,
      r2Key: shareable.r2_key,
    }),
    isHistoricalVersion
      ? null
      : latestOtherCommentCreatedAt(db, shareable.id, user.id),
    rendersCurrentVersion
      ? countShareableViewers(db, {
          shareableId: shareable.id,
          requesterUserId: user.id,
        }).catch((error: unknown) => {
          logErrorDiagnostic('viewer list count failed', error)
          return null
        })
      : null,
    shareable.owner_kind === 'bot'
      ? loadBridgeAttributionOrNull(db, displayedVersion.id)
      : null,
    isStaticSite ? loadBundlePaths(db, displayedVersion.id) : null,
  ])
  const { canReplaceFile, grants, hasDirectGrants, retentionMetadata } =
    management
  const versions = historyRows.map((version) => ({
    ...version,
    isDisplayed: version.id === displayedVersion.id,
  }))
  const displayedHistoryVersion = versions.find(
    (version) => version.id === displayedVersion.id,
  )
  if (!displayedHistoryVersion) {
    const removed = canManageRetention
      ? await removedVersionResponse(
          db,
          shareable.id,
          requestedVersionId,
          userInfo,
          `/a/${shareable.id}`,
        )
      : null
    if (removed) return removed
    throw new Response('Not found', { status: 404 })
  }
  const displayedVersionOrdinal = displayedHistoryVersion.ordinal
  const [comments, revisitContext, bridgeRequester] = await Promise.all([
    isHistoricalVersion
      ? ([] as ReadonlyArray<CommentThreadView>)
      : loadCommentThreads(db, commentAccess, user),
    rendersCurrentVersion
      ? loadViewerRevisitContext(db, {
          shareableId: shareable.id,
          viewerUserId: user.id,
          currentVersionId: shareable.current_version_id!,
          versions,
        }).catch((error: unknown) => {
          logErrorDiagnostic('viewer revisit context failed', error)
          return null
        })
      : null,
    bridgeRequesterPresentation(
      db,
      bridgeAttribution,
      shareable.workspace_id,
      shareable.artifact_workspace_hd,
      shareable.artifact_workspace_email_domain,
      shareable.container_creator_email,
      { allowEmailFallback: shareable.workspace_id === user.workspaceId },
    ),
  ])
  const canViewViewerList = viewerListStats?.requesterEligible ?? false
  const showViewerListMetaEntry = canViewViewerList
  const viewerListCount = canViewViewerList
    ? Number(viewerListStats?.viewerCount ?? 0)
    : 0
  const canMove = isOwner || commentAccess.isWorkspaceAdmin
  const ownerName = shareable.owner_name
  const ownerKind = shareable.owner_kind
  const ownerInitial = getOwnerInitial(ownerName, shareable.owner_email)
  const baseArtifact = {
    id: shareable.id,
    storageKey,
    name: fileName,
    derivedTitle: shareable.derived_title,
    titleOverride: shareable.title_override,
    description: shareable.description,
    entrypointPath: displayedVersion.entrypoint_path,
    ownerId: shareable.owner_user_id,
    ownerEmail: shareable.owner_email,
    ownerName,
    bridgeRequesterLabel: bridgeRequester.label,
    ownerImage: shareable.owner_image,
    ownerInitial,
    ownerIsExternal: bridgeAttribution
      ? bridgeRequester.isExternal
      : isExternalAuthorEmail(
          shareable.owner_email,
          shareable.artifact_workspace_hd,
          shareable.container_creator_email,
        ),
    ownerKind,
    viewCount: Number(shareable.view_count ?? 0),
    visibility: shareable.visibility,
    ogImageKey: shareable.updated_at,
    projectBaseVisibility:
      shareable.return_project_kind === 'project'
        ? shareable.return_project_base_visibility
        : null,
    defaultReturnTo: canReturnToProject
      ? `/projects/${shareable.return_project_id}`
      : '/',
    projectId: canReturnToProject ? shareable.return_project_id : null,
    projectName: canReturnToProject ? shareable.return_project_name : null,
    linkExpiresAt: shareable.link_expires_at,
    linkExpired:
      linkAccess?.kind === 'expired' ||
      (linkAccess?.kind === 'suspended' && linkAccess.expired),
    linkSuspended: linkAccess?.kind === 'suspended',
    linkSuspendedReason:
      isOwner && linkAccess?.kind === 'suspended' ? linkAccess.reason : null,
    canAppealLinkSuspension: isOwner,
    linkSharingAvailable: linkPolicy.linkSharingEnabled,
    linkExpiryDefaultDays: linkPolicy.linkExpiryDefaultDays,
    linkExpiryMaxDays: linkPolicy.linkExpiryMaxDays,
    canReopenExpiredLink: isOwner || commentAccess.isWorkspaceAdmin,
    canMove,
    workspaceHd: user.hd,
    workspaceMsTenantId: user.msTenantId,
  }

  if (isStaticSite) {
    const sandboxUrl = await signSandboxUrl(
      {
        uid: user.id,
        wid: shareable.workspace_id,
        aid: shareable.id,
        vid: displayedVersion.id,
        fid: displayedVersion.r2_key,
        t: 'static_site',
        jti: nanoid(),
      },
      env.BETTER_AUTH_SECRET,
      env,
      displayedVersion.entrypoint_path ?? undefined,
    )
    if (canTrackView) {
      const { recencyWrite, followUps } = viewFollowUps({
        db,
        dedupKv: env.VIEW_DEDUP,
        user,
        shareableId: shareable.id,
        hmacSecret: env.BETTER_AUTH_SECRET,
        live: env.ARTIFACT_LIVE,
        currentPublishedAt: shareable.current_published_at,
        currentCommentCreatedAt: latestCommentCreatedAt,
      })
      await recencyWrite
      context.get(ctxContext).waitUntil(Promise.all(followUps))
    }

    return {
      kind: 'static_site',
      canTrackView,
      user: userInfo,
      artifact: {
        ...baseArtifact,
        canReplaceFile,
        canChangeVisibility: isOwner,
        availableVisibilities,
        currentVersionId: shareable.current_version_id,
        displayedVersionId: displayedVersion.id,
        displayedVersionOrdinal,
        isHistoricalVersion,
        canChangeRetention: canManageRetention,
        ...retentionMetadata,
        versions,
        grants,
        hasDirectGrants,
        comments,
        revisitContext,
        showViewerListMetaEntry,
        viewerListCount,
      },
      sandboxUrl,
      bundlePaths: bundleFiles ?? [],
      fallbackToIndex: Number(displayedVersion.fallback_to_index) === 1,
      canonicalUrl: canonicalUrlString,
      linkSafety: null,
    }
  }

  const renderType =
    detectedRenderType === 'static_site' ? null : detectedRenderType
  if (!renderType) {
    return {
      kind: 'unsupported',
      user: userInfo,
      artifact: {
        ...baseArtifact,
        name: fileName,
        canReplaceFile,
        canChangeVisibility: isOwner,
        currentVersionId: shareable.current_version_id,
        displayedVersionId: displayedVersion.id,
        displayedVersionOrdinal,
        isHistoricalVersion,
        canChangeRetention: canManageRetention,
        ...retentionMetadata,
        versions,
        grants,
        hasDirectGrants,
        comments,
        ownerEmail: shareable.owner_email,
        availableVisibilities,
      },
    }
  }

  const sandboxUrl = await signSandboxUrl(
    {
      uid: user.id,
      wid: shareable.workspace_id,
      aid: shareable.id,
      vid: displayedVersion.id,
      fid: displayedVersion.r2_key,
      t: renderType,
      jti: nanoid(),
    },
    env.BETTER_AUTH_SECRET,
    env,
    displayedVersion.entrypoint_path ?? undefined,
  )

  if (canTrackView) {
    const { recencyWrite, followUps } = viewFollowUps({
      db,
      dedupKv: env.VIEW_DEDUP,
      user,
      shareableId: shareable.id,
      hmacSecret: env.BETTER_AUTH_SECRET,
      live: env.ARTIFACT_LIVE,
      currentPublishedAt: shareable.current_published_at,
      currentCommentCreatedAt: latestCommentCreatedAt,
    })
    await recencyWrite
    context.get(ctxContext).waitUntil(Promise.all(followUps))
  }

  return {
    kind: 'ok',
    canTrackView,
    user: userInfo,
    artifact: {
      ...baseArtifact,
      canReplaceFile,
      canChangeVisibility: isOwner,
      availableVisibilities,
      currentVersionId: shareable.current_version_id,
      displayedVersionId: displayedVersion.id,
      displayedVersionOrdinal,
      isHistoricalVersion,
      canChangeRetention: canManageRetention,
      ...retentionMetadata,
      versions,
      grants,
      hasDirectGrants,
      comments,
      revisitContext,
      showViewerListMetaEntry,
      viewerListCount,
    },
    renderType,
    sandboxUrl,
    canonicalUrl: canonicalUrlString,
    linkSafety: null,
  }
}

async function deniedAudienceResponse(
  db: Db,
  input: {
    user: SessionUser
    userInfo: UserInfo
    ownerManagementAccess: boolean
    linkSuspended: boolean
    artifact: {
      id: string
      storageKey: string
      workspaceId: string
      name: string
      derivedTitle: string | null
      titleOverride: string | null
      visibility: Visibility
      ownerEmail: string | null
    }
  },
): Promise<LoaderData> {
  const { artifact, user, userInfo } = input
  const sameWorkspace = artifact.workspaceId === user.workspaceId
  if (input.linkSuspended && !sameWorkspace) {
    return forbidden({
      kind: 'unavailable',
      user: userInfo,
      reason: 'link-suspended',
    })
  }
  if (input.ownerManagementAccess) {
    return forbidden({
      kind: 'source-missing',
      user: userInfo,
      artifact: { id: artifact.id },
    })
  }
  const requestStatus = await getRequesterAccessRequestStatus(
    db,
    artifact.id,
    user.id,
  )
  return forbidden(
    sameWorkspace
      ? {
          kind: 'denied-internal',
          user: userInfo,
          emailVerified: user.emailVerified,
          requestStatus,
          artifact: {
            id: artifact.id,
            storageKey: artifact.storageKey,
            name: artifact.name,
            derivedTitle: artifact.derivedTitle,
            titleOverride: artifact.titleOverride,
            visibility: artifact.visibility,
            ownerEmail: artifact.ownerEmail,
          },
        }
      : {
          kind: 'denied-external',
          user: userInfo,
          artifactId: artifact.id,
          emailVerified: user.emailVerified,
          requestStatus,
        },
  )
}

async function loadManagementCapabilities(
  db: Db,
  input: {
    user: SessionUser
    shareableId: string
    isOwner: boolean
    canManageRetention: boolean
    retainVersions: number | null
    publisherManaged: boolean
  },
) {
  const [grantResult, extraProtectedCurrentVersion, selfUploadAllowed] =
    await Promise.all([
      input.isOwner ? listGrants(db, input.user, input.shareableId) : undefined,
      input.canManageRetention &&
      input.retainVersions != null &&
      input.publisherManaged
        ? hasExtraProtectedCurrentVersion(db, input.shareableId)
        : false,
      !input.isOwner && input.user.selfUploadEnabled === true
        ? canUpdateShareableVersion(db, input.user, input.shareableId)
        : false,
    ])
  const grants = grantResult?.kind === 'ok' ? grantResult.grants : []
  return {
    grants,
    hasDirectGrants: grantResult?.kind === 'ok' ? grants.length > 0 : undefined,
    canReplaceFile: input.isOwner || selfUploadAllowed,
    retentionMetadata: input.canManageRetention
      ? {
          retainVersions: input.retainVersions,
          publisherManaged: input.publisherManaged,
          extraProtectedCurrentVersion,
        }
      : {},
  }
}

async function loadBundlePaths(
  db: Db,
  versionId: string,
): Promise<ReadonlyArray<string>> {
  const files = await db
    .selectFrom('version_files')
    .select('path')
    .where('version_id', '=', versionId)
    .execute()
  return files.map((file) => file.path)
}

async function buildLinkAnonymousResponse(
  db: ReturnType<typeof createDb>,
  shareable: {
    id: string
    name: string
    derived_title: string | null
    title_override: string | null
    description: string | null
    owner_user_id: string
    owner_email: string | null
    owner_kind: 'human' | 'bot'
    owner_name: string | null
    owner_image: string | null
    owner_created_at: string
    workspace_id: string
    artifact_workspace_hd: string | null
    artifact_workspace_email_domain: string | null
    artifact_workspace_plan: BillingPlan | null
    container_creator_email: string | null
    r2_key: string
    entrypoint_path: string | null
    fallback_to_index: number | null
    current_version_id: string | null
    current_published_at: string | null
    version_artifact_kind: string | null
    artifact_kind: string
    visibility: string
    view_count: number | null
    updated_at: string
    container_id: string | null
    return_project_kind: string | null
    return_project_base_visibility: string | null
    return_project_id: string | null
    return_project_name: string | null
  },
  request: Request,
  context: Route.LoaderArgs['context'],
  canonicalUrl: string,
  options: { redirectToLinkDomain: boolean },
  opened: Exclude<access.OpenedShareable<unknown>, { kind: 'not-found' }>,
): Promise<LoaderData> {
  const storageKey = shareable.r2_key
  const artifactMimeType =
    shareable.version_artifact_kind === 'markdown_page'
      ? 'text/markdown'
      : 'text/html'

  if (opened.kind !== 'open' && opened.facts.linkSuspended) {
    return {
      kind: 'unavailable',
      user: null,
      appOrigin: env.BETTER_AUTH_URL,
      reason: 'link-suspended',
    }
  }
  if (opened.kind !== 'open') {
    return { kind: 'unavailable', user: null, appOrigin: env.BETTER_AUTH_URL }
  }

  if (options.redirectToLinkDomain) {
    const requestUrl = new URL(request.url)
    const redirectUrl = new URL(
      linkViewerHistoryUrl('/', requestUrl.search, ''),
      canonicalUrl,
    )
    throw new Response(null, {
      status: 301,
      headers: {
        Location: redirectUrl.toString(),
        'Cache-Control': 'private, no-store',
      },
    })
  }

  const fileName = shareable.name
  const isStaticSite = shareable.version_artifact_kind === 'static_site'
  const [lowTrust, bridgeAttribution, bundlePaths, text] = await Promise.all([
    anonymousLinkLowTrust(db, shareable),
    shareable.owner_kind === 'bot'
      ? loadBridgeAttributionOrNull(db, shareable.current_version_id!)
      : null,
    isStaticSite ? loadBundlePaths(db, shareable.current_version_id!) : null,
    loadViewerText(shareable),
  ])
  const ownerName = shareable.owner_name
  const ownerInitial = getOwnerInitial(ownerName, shareable.owner_email ?? '')
  const bridgeRequester = await bridgeRequesterPresentation(
    db,
    bridgeAttribution,
    shareable.workspace_id,
    shareable.artifact_workspace_hd,
    shareable.artifact_workspace_email_domain,
    shareable.container_creator_email,
    { allowEmailFallback: false },
  )
  const baseArtifact = {
    id: shareable.id,
    storageKey,
    entrypointPath: shareable.entrypoint_path,
    text: lowTrust ? null : text,
    name: fileName,
    derivedTitle: shareable.derived_title,
    titleOverride: shareable.title_override,
    description: shareable.description,
    ownerId: shareable.owner_user_id,
    ownerEmail: shareable.owner_email,
    ownerName,
    bridgeRequesterLabel: bridgeRequester.label,
    ownerImage: shareable.owner_image,
    ownerInitial,
    ownerIsExternal: bridgeRequester.isExternal,
    ownerKind: shareable.owner_kind,
    viewCount: Number(shareable.view_count ?? 0),
    visibility: shareable.visibility as Visibility,
    ogImageKey: shareable.updated_at,
    projectBaseVisibility: null,
    defaultReturnTo: '/',
    projectId: null,
    projectName: null,
    canMove: false,
    workspaceHd: null,
    workspaceMsTenantId: null,
    canReplaceFile: false,
    canChangeVisibility: false,
    availableVisibilities: [] as ReadonlyArray<EditableVisibility>,
    currentVersionId: shareable.current_version_id,
    displayedVersionId: shareable.current_version_id!,
    displayedVersionOrdinal: 1,
    isHistoricalVersion: false,
    versions: [] as ReadonlyArray<VersionRow>,
    grants: [] as ReadonlyArray<GrantEntry>,
    comments: [] as ReadonlyArray<CommentThreadView>,
    linkExpiresAt: null,
    linkExpired: false,
    linkSuspended: false,
    linkSuspendedReason: null,
    canAppealLinkSuspension: false,
    linkSharingAvailable: false,
    linkExpiryDefaultDays: null,
    linkExpiryMaxDays: null,
    canReopenExpiredLink: false,
  }

  let anonymousCookieHeader: string | null = null
  const isPrefetch = isPrefetchRequest(request)
  const canTrackView = !isPrefetch
  if (!isPrefetch) {
    const anonymousView = await anonymousViewIdentifier(
      request,
      env.BETTER_AUTH_SECRET,
    )
    anonymousCookieHeader = anonymousView.cookieHeader
    const viewRecord = recordViewAndNotifyViewCount(
      db,
      env.VIEW_DEDUP,
      shareable.id,
      anonymousView.identifier,
      {
        hmacSecret: env.BETTER_AUTH_SECRET,
      },
      env.ARTIFACT_LIVE,
    )
    const signalRecord = viewRecord.then(
      (result) =>
        recordAnonymousViewSignalAndMaybeJudge(db, env, {
          shareableId: shareable.id,
          workspaceId: shareable.workspace_id,
          request,
          counted: result?.counted === true,
        }),
      () => undefined,
    )
    context.get(ctxContext).waitUntil(
      Promise.all([
        viewRecord.catch((error) => {
          logErrorDiagnostic('anonymous_view_record_failed', error, {
            shareableId: shareable.id,
          })
        }),
        signalRecord.catch((error) => {
          logLinkAbuseSignalFailure(shareable.id, error)
        }),
      ]).then(() => undefined),
    )
  }

  const sandboxUrl = await signSandboxUrl(
    {
      uid: null,
      wid: shareable.workspace_id,
      aid: shareable.id,
      vid: shareable.current_version_id!,
      fid: storageKey,
      t: isStaticSite
        ? 'static_site'
        : shareable.version_artifact_kind === 'pdf'
          ? 'pdf'
          : shareable.version_artifact_kind === 'video'
            ? 'video'
            : (detectArtifactType(artifactMimeType, fileName) ?? 'html'),
      jti: nanoid(),
    },
    env.BETTER_AUTH_SECRET,
    env,
    shareable.entrypoint_path ?? undefined,
  )

  if (isStaticSite) {
    return withAnonymousCookie(
      {
        kind: 'static_site',
        canTrackView,
        user: null,
        artifact: baseArtifact,
        sandboxUrl,
        bundlePaths: bundlePaths ?? [],
        fallbackToIndex: Number(shareable.fallback_to_index) === 1,
        canonicalUrl,
        appOrigin: env.BETTER_AUTH_URL,
        linkSafety: { lowTrust },
      },
      anonymousCookieHeader,
    )
  }

  const renderType =
    shareable.version_artifact_kind === 'pdf'
      ? 'pdf'
      : shareable.version_artifact_kind === 'video'
        ? 'video'
        : detectArtifactType(artifactMimeType, fileName)
  if (!renderType) {
    return { kind: 'unavailable', user: null, appOrigin: env.BETTER_AUTH_URL }
  }

  return withAnonymousCookie(
    {
      kind: 'ok',
      canTrackView,
      user: null,
      artifact: baseArtifact,
      renderType,
      sandboxUrl,
      canonicalUrl,
      appOrigin: env.BETTER_AUTH_URL,
      linkSafety: { lowTrust },
    },
    anonymousCookieHeader,
  )
}

const VIEWER_TEXT_CHARS = 20_000

async function loadViewerText(shareable: {
  id: string
  r2_key: string
  entrypoint_path: string | null
  version_artifact_kind: string | null
}): Promise<ViewerArtifactText | null> {
  try {
    const loaded = await readArtifactText({
      r2_key: shareable.r2_key,
      entrypoint_path: shareable.entrypoint_path,
      artifact_kind: shareable.version_artifact_kind,
    })
    if (!loaded?.text.trim()) return null
    return {
      format: loaded.format,
      text: loaded.text.slice(0, VIEWER_TEXT_CHARS),
      truncated: loaded.text.length > VIEWER_TEXT_CHARS,
    }
  } catch (error) {
    logErrorDiagnostic('viewer_text_failed', error, {
      shareableId: shareable.id,
    })
    return null
  }
}

function loadBridgeAttribution(
  db: ReturnType<typeof createDb>,
  versionId: string,
) {
  return db
    .selectFrom('bridge_operations')
    .select(['requester_display_name', 'requester_verified_email'])
    .where('version_id', '=', versionId)
    .executeTakeFirst()
}

async function loadBridgeAttributionOrNull(
  db: ReturnType<typeof createDb>,
  versionId: string,
) {
  try {
    return await loadBridgeAttribution(db, versionId)
  } catch (error) {
    logErrorDiagnostic('bridge attribution failed', error)
    return null
  }
}

const EMAIL_ADDRESS_IN_TEXT = /[^\s<>]+@[^\s<>]+/u

async function bridgeRequesterPresentation(
  db: ReturnType<typeof createDb>,
  attribution: Awaited<ReturnType<typeof loadBridgeAttribution>> | null,
  workspaceId: string,
  workspaceHd: string | null,
  workspaceEmailDomain: string | null,
  selfEmail: string | null,
  options: { allowEmailFallback: boolean },
) {
  if (!attribution) return { label: null, isExternal: false }

  const displayName = attribution.requester_display_name
  const displayNameIsEmail =
    displayName !== null && EMAIL_ADDRESS_IN_TEXT.test(displayName)
  const label =
    (displayNameIsEmail ? null : displayName) ??
    (options.allowEmailFallback ? attribution.requester_verified_email : null)

  const workspaceDomain = workspaceHd ?? workspaceEmailDomain
  let isExternal =
    label !== null &&
    isExternalAuthorEmail(
      attribution.requester_verified_email,
      workspaceDomain,
      selfEmail,
    )
  if (isExternal) {
    try {
      const activeMember = await db
        .selectFrom('users')
        .innerJoin('workspace_members', (join) =>
          join
            .onRef('workspace_members.user_id', '=', 'users.id')
            .on('workspace_members.workspace_id', '=', workspaceId),
        )
        .select('users.id')
        .where('users.kind', '=', 'human')
        .where('workspace_members.status', '!=', 'removed')
        .where(
          lowerEmail('users.email'),
          '=',
          attribution.requester_verified_email,
        )
        .executeTakeFirst()
      if (activeMember) isExternal = false
    } catch (error) {
      logErrorDiagnostic('bridge requester membership lookup failed', error)
    }
  }
  if (isExternal) {
    const requesterDomain = normalizeEmailDomain(
      attribution.requester_verified_email,
    )
    let claimedWorkspaceId: string | null = null
    try {
      claimedWorkspaceId = requesterDomain
        ? await findWorkspaceIdByDomainClaim(db, requesterDomain)
        : null
    } catch (error) {
      logErrorDiagnostic('bridge requester domain claim lookup failed', error)
    }
    if (claimedWorkspaceId === workspaceId) isExternal = false
  }

  return {
    label,
    isExternal,
  }
}

function withAnonymousCookie(
  payload: LoaderData,
  cookieHeader: string | null,
): LoaderData {
  if (!cookieHeader) return payload
  return data(payload, {
    headers: { 'Set-Cookie': cookieHeader },
  }) as unknown as LoaderData
}

function forbidden(payload: LoaderData) {
  return data(payload, { status: 403 }) as unknown as LoaderData
}

function viewFollowUps({
  db,
  dedupKv,
  user,
  shareableId,
  hmacSecret,
  live,
  currentPublishedAt,
  currentCommentCreatedAt,
}: {
  db: ReturnType<typeof createDb>
  dedupKv: KVNamespace
  user: SessionUser
  shareableId: string
  hmacSecret: string
  live: Cloudflare.Env['ARTIFACT_LIVE']
  currentPublishedAt: string | null
  currentCommentCreatedAt: string | null
}): { recencyWrite: Promise<void>; followUps: Promise<unknown>[] } {
  const followUps: Promise<unknown>[] = []
  const recencyWrite = recordViewerRecency(db, shareableId, user.id, {
    versionSeenThroughAt: currentPublishedAt,
    commentSeenThroughAt: currentCommentCreatedAt,
  }).catch((err) => {
    logErrorDiagnostic('view_recency_write_failed', err, {
      shareable_id: shareableId,
    })
  })
  const view = recencyWrite.then(() =>
    recordViewAndNotifyViewCount(
      db,
      dedupKv,
      shareableId,
      { kind: 'user', id: user.id },
      {
        hmacSecret,
        versionSeenThroughAt: currentPublishedAt,
        commentSeenThroughAt: currentCommentCreatedAt,
        deferAfterRecency: true,
      },
      live,
    ),
  )
  const settledView = view.catch((err) => {
    logErrorDiagnostic('view_record_write_failed', err, {
      shareable_id: shareableId,
    })
    return undefined
  })
  followUps.push(
    settledView
      .then((result) => result?.deferred)
      .catch((err) => {
        logErrorDiagnostic('view_event_write_failed', err, {
          shareable_id: shareableId,
        })
      }),
  )
  return {
    recencyWrite,
    followUps,
  }
}

async function loadHistoryVersions(
  db: ReturnType<typeof createDb>,
  shareableId: string,
  currentVersionId: string | null,
  displayedVersionId: string,
  mayShowCreatorEmail: boolean,
): Promise<ReadonlyArray<VersionRow>> {
  const rows = await db
    .selectFrom('versions')
    .leftJoin('users', 'users.id', 'versions.created_by_id')
    .select([
      'versions.id',
      'versions.label',
      'versions.number',
      'versions.created_at as createdAt',
      'versions.created_by_publisher_client_id as publisherClientId',
      'versions.size_bytes as sizeBytes',
      'users.email as createdByEmail',
      'users.name as createdByName',
      'versions.created_by_agent_profile_id as createdByAgentProfileId',
    ])
    .where('versions.shareable_id', '=', shareableId)
    .where('versions.status', '=', 'published')
    .where('versions.published_at', 'is not', null)
    .orderBy('versions.number', 'desc')
    .orderBy('versions.id', 'desc')
    .limit(50)
    .execute()

  const versions = rows.map((row) => ({
    id: row.id,
    label: row.label,
    ordinal: Number(row.number),
    createdAt: row.createdAt,
    scheduledUpdate: row.publisherClientId != null,
    sizeBytes: row.sizeBytes,
    isCurrent: row.id === currentVersionId,
    createdByLabel:
      row.publisherClientId != null
        ? null
        : row.createdByAgentProfileId
          ? 'Agent'
          : (row.createdByName ??
            (mayShowCreatorEmail ? row.createdByEmail : null) ??
            'User'),
  }))
  if (versions.some((version) => version.id === displayedVersionId)) {
    return versions
  }

  const displayedRow = await db
    .selectFrom('versions')
    .leftJoin('users', 'users.id', 'versions.created_by_id')
    .select([
      'versions.id',
      'versions.label',
      'versions.created_at as createdAt',
      'versions.created_by_publisher_client_id as publisherClientId',
      'versions.size_bytes as sizeBytes',
      'users.email as createdByEmail',
      'users.name as createdByName',
      'versions.created_by_agent_profile_id as createdByAgentProfileId',
      'versions.number as ordinal',
    ])
    .where('versions.shareable_id', '=', shareableId)
    .where('versions.id', '=', displayedVersionId)
    .where('versions.status', '=', 'published')
    .where('versions.published_at', 'is not', null)
    .executeTakeFirst()
  if (!displayedRow) return versions

  return [
    ...versions,
    {
      id: displayedRow.id,
      label: displayedRow.label,
      ordinal: Number(displayedRow.ordinal),
      createdAt: displayedRow.createdAt,
      scheduledUpdate: displayedRow.publisherClientId != null,
      sizeBytes: displayedRow.sizeBytes,
      isCurrent: displayedRow.id === currentVersionId,
      createdByLabel:
        displayedRow.publisherClientId != null
          ? null
          : displayedRow.createdByAgentProfileId
            ? 'Agent'
            : (displayedRow.createdByName ??
              (mayShowCreatorEmail ? displayedRow.createdByEmail : null) ??
              'User'),
    },
  ]
}

async function removedVersionResponse(
  db: ReturnType<typeof createDb>,
  shareableId: string,
  versionId: string | null | undefined,
  user: UserInfo | null,
  latestUrl: string,
): Promise<LoaderData | null> {
  if (!versionId) return null
  const removed = await isRemovedArtifactVersion(db, shareableId, versionId)
  return removed
    ? (data(
        { kind: 'version-removed', user, latestUrl },
        {
          status: 410,
          headers: { 'Cache-Control': 'private, no-store' },
        },
      ) as unknown as LoaderData)
    : null
}
