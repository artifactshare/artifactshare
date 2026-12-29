import { CommentPageSessionContext } from './use-comment-page'
import { DELIVERY_UNAVAILABLE_PATH } from '~/lib/hosts'
import type { ViewerRevisitContext } from '~/lib/viewer-revisit'
import type { VersionSkillLabel } from '~/services/skill/skill-read.server'
import { toast } from 'sonner'
import {
  useCallback,
  useEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { useLocation, useNavigate, useRevalidator } from 'react-router'
import { VersionWidget, type VersionRow } from './history-panel'
import { ViewerHistoryPanel } from './viewer-history-panel'
import { DropCatcher } from './drop-catcher'
import { ViewerChrome } from './viewer-chrome'
import { CommentLocationsContext } from './comment-locations-context'
import { CommentPanel } from './comment-panel'
import { ViewerListPanel } from './viewer-list-panel'
import {
  createViewerShellState,
  viewerShellReducer,
  type ViewerListOpenedFrom,
  type ViewerPanel,
} from './viewer-shell-state'
import { useLatestVersionNotice } from '../+hooks/use-latest-version-notice'
import { useViewerComments } from '../+hooks/use-viewer-comments'
import { useViewerFileDrag } from '../+hooks/use-viewer-file-drag'
import { useViewerList } from '../+hooks/use-viewer-list'
import { SandboxFrame } from './sandbox-frame'
import { ArtifactTextFallback } from './artifact-text-fallback'
import type { ViewerArtifactText } from '../+loader.server'
import {
  pdfCommentPage,
  PdfPageContext,
  type PdfCommentPage,
  type PdfPageBridge,
} from './pdf-page-context'
import { type CommentThreadView } from '~/lib/comments'
import { InlineCommentPopover } from './inline-comment-popover'
import { pendingAnchorKey } from './inline-comment-popover-utils'
import { TextSelectionCommentChip } from './text-selection-comment-chip'
import { TextSelectionCommentPopover } from './text-selection-comment-popover'
import { getActiveElement } from './viewer-dom'
import {
  useReplaceVersion,
  type ReplaceVersionInput,
} from '../+hooks/use-replace-version'
import { useT } from '~/hooks/use-t'
import { useAdjustOnChange } from '~/hooks/use-adjust-on-change'
import { displayTitle } from '~/lib/display-title'
import {
  artifactSupportsComments,
  type ArtifactType,
} from '~/lib/artifact-type'
import { linkNavigationModeFor } from '~/lib/viewer-navigation'
import { latestViewerHash } from '~/lib/viewer-hash'
import { type UserInfo } from '~/lib/user'
import { filesFromDrop } from '~/lib/upload-drop-items'
import {
  artifactSupportsExport,
  defaultExportPath,
  downloadFile,
  fetchExportSource,
  htmlDownloadFileName,
  resolveExportHtml,
  resolveExportMarkdown,
  resolveMarkdownDownload,
  type ExportSourceData,
} from './export-actions'
import { Link } from 'react-router'
import { cn } from '@artifactshare/ui/utils'
import type { MeetingRecord } from '~/lib/meeting'
import { TranscriptPanel } from './transcript-panel'

export type ViewerShellArtifact = {
  id: string
  name: string
  derivedTitle: string | null
  titleOverride: string | null
  entrypointPath?: string | null
  canReplaceFile?: boolean
  currentVersionId?: string | null
  displayedVersionId?: string
  displayedVersionOrdinal?: number
  isHistoricalVersion?: boolean
  canChangeRetention?: boolean
  retainVersions?: number | null
  publisherManaged?: boolean
  extraProtectedCurrentVersion?: boolean
  versions?: ReadonlyArray<VersionRow>
  displayedVersionSkill?: VersionSkillLabel | null
  comments?: ReadonlyArray<CommentThreadView>
  revisitContext?: ViewerRevisitContext | null
  text?: ViewerArtifactText | null
  meeting?: MeetingRecord | null
} & Parameters<typeof ViewerChrome>[0]['artifact']

const emptyCommentThreads: ReadonlyArray<CommentThreadView> = []

export function viewerTextAnchorsEnabled(
  renderType: string | null | undefined,
  isHistoricalVersion: boolean,
): boolean {
  return (
    !isHistoricalVersion &&
    (renderType === 'html' ||
      renderType === 'md' ||
      renderType === 'static_site')
  )
}

type ViewerShellProps = {
  artifact: ViewerShellArtifact
  user: UserInfo | null
  renderType: ArtifactType | null
  sandboxUrl: string | null
  bundlePaths: ReadonlyArray<string>
  fallbackToIndex?: boolean
  children?: ReactNode
  appOrigin?: string
  analyticsMode?: 'enabled' | 'disabled'
  linkSafety?: { lowTrust: boolean } | null
}
export function ViewerShell(props: ViewerShellProps) {
  const controller = useViewerShellController(props)
  return (
    <PdfPageContext value={controller.pdfPageBridge}>
      <CommentPageSessionContext value={controller.comments.pageSession}>
        <ViewerShellView {...controller} />
      </CommentPageSessionContext>
    </PdfPageContext>
  )
}

function useViewerShellController({
  artifact,
  user,
  renderType,
  sandboxUrl,
  bundlePaths,
  fallbackToIndex = false,
  children,
  appOrigin,
  analyticsMode = 'disabled',
  linkSafety,
}: ViewerShellProps) {
  const { t } = useT()
  const routerLocation = useLocation()
  const navigate = useNavigate()
  const revalidator = useRevalidator()
  const search = new URLSearchParams(routerLocation.search)
  const accessRequestId = search.get('access-request')
  const targetCommentId = search.get('comment')
  const [state, dispatch] = useReducer(viewerShellReducer, null, () =>
    createViewerShellState(
      artifact.id,
      accessRequestId !== null
        ? 'access-requests'
        : artifact.meeting && search.get('panel') === 'transcript'
          ? 'transcript'
          : null,
    ),
  )
  if (state.artifactId !== artifact.id) {
    dispatch({ type: 'artifact-changed', artifactId: artifact.id })
  }
  const {
    diagnosticsAccess,
    canReplaceFile,
    isHistoricalVersion,
    canReplaceCurrentFile,
    canViewHistory,
    replaceMode,
    commentsEnabled,
    newThreadComposerEnabled,
    commentLocationsShown,
    exportSupported,
  } = viewerCapabilities(artifact, user, renderType)
  const frameTitle = displayTitle(artifact)
  const viewerRef = useRef<HTMLDivElement | null>(null)
  const historyReturnFocusRef = useRef<HTMLElement | null>(null)
  const clearAccessRequestParam = useCallback(() => {
    if (accessRequestId === null) return
    const params = new URLSearchParams(routerLocation.search)
    params.delete('access-request')
    if (targetCommentId !== null) params.delete('comment')
    void navigate(
      {
        pathname: routerLocation.pathname,
        hash: latestViewerHash(),
        search: params.size > 0 ? `?${params.toString()}` : '',
      },
      { replace: true, preventScrollReset: true },
    )
  }, [
    accessRequestId,
    navigate,
    routerLocation.pathname,
    routerLocation.search,
    targetCommentId,
  ])
  const closeAccessRequests = useCallback(() => {
    dispatch({ type: 'panel-closed', panel: 'access-requests' })
    clearAccessRequestParam()
  }, [clearAccessRequestParam])
  const [liveConnected, setLiveConnected] = useState(false)
  const latestVersion = useLatestVersionNotice(
    latestVersionOptions(
      artifact,
      user,
      isHistoricalVersion,
      commentsEnabled && liveConnected,
    ),
  )
  const [viewCountState, setViewCountState] = useState(() => ({
    artifactId: artifact.id,
    viewCount: artifact.viewCount,
  }))
  const viewCount =
    viewCountState.artifactId === artifact.id
      ? Math.max(viewCountState.viewCount, artifact.viewCount)
      : artifact.viewCount
  const artifactForChrome = useMemo(
    () => ({ ...artifact, viewCount, canReplaceFile: canReplaceCurrentFile }),
    [artifact, canReplaceCurrentFile, viewCount],
  )
  const handleViewCountChanged = useCallback(
    (nextViewCount: number) => {
      setViewCountState((current) =>
        mergeLiveViewCount(current, artifact, nextViewCount),
      )
    },
    [artifact],
  )
  const handleCommentsPanelOpenChange = useCallback(
    (open: boolean) => {
      if (!open) {
        dispatch({ type: 'panel-closed', panel: 'comments' })
        return
      }
      clearAccessRequestParam()
      dispatch({ type: 'panel-opened', panel: 'comments' })
    },
    [clearAccessRequestParam],
  )
  const textAnchorsEnabled = viewerTextAnchorsEnabled(
    renderType,
    isHistoricalVersion,
  )
  const [commentLocation, setCommentLocation] = useState<string | null>(null)
  const [shownPdfPage, setShownPdfPage] = useState<PdfCommentPage | null>(null)
  const [pdfOpenRequest, setPdfOpenRequest] = useState<{
    pageNumber: number
    versionId: string | null
  } | null>(null)
  const commentPage = pdfCommentPage(shownPdfPage, {
    renderType,
    isHistoricalVersion,
    currentVersionId: artifact.currentVersionId ?? null,
  })
  const pdfPageBridge = useMemo<PdfPageBridge | null>(
    () =>
      renderType === 'pdf'
        ? {
            page: commentPage,
            onPageChange: (versionId, page) =>
              setShownPdfPage(
                page ? { versionId, pageNumber: page.pageNumber } : null,
              ),
            openRequest: pdfOpenRequest,
            displayedVersionId: artifact.currentVersionId ?? null,
            openPage: (pageNumber, versionId) =>
              setPdfOpenRequest({ pageNumber, versionId }),
          }
        : null,
    [renderType, commentPage, pdfOpenRequest, artifact.currentVersionId],
  )
  const comments = useViewerComments({
    framePresent: Boolean(sandboxUrl),
    artifactId: artifact.id,
    ...viewerCommentContext(artifact, user, renderType, commentLocation),
    targetCommentId,
    liveEnabled: commentsEnabled,
    onViewCountChanged: handleViewCountChanged,
    onVersionChanged: latestVersion.markVersionChanged,
    onVersionReconcile: latestVersion.reconcile,
    onLiveConnectionChanged: setLiveConnected,
    onPanelOpenChange: handleCommentsPanelOpenChange,
  })
  const openViewerPanel = useCallback(
    (panel: Exclude<ViewerPanel, 'comments'>) => {
      if (panel === 'access-requests') {
        comments.returnFocusRef.current = null
        historyReturnFocusRef.current = null
      } else {
        clearAccessRequestParam()
      }
      comments.changePanelOpen(false)
      dispatch({ type: 'panel-opened', panel })
    },
    [
      clearAccessRequestParam,
      comments.changePanelOpen,
      comments.returnFocusRef,
    ],
  )
  useAdjustOnChange(accessRequestId, (id) => {
    if (id !== null) openViewerPanel('access-requests')
  })
  const { clearLocationComments } = comments
  const handleCommentLocationChange = useCallback(
    (location: string | null) => {
      setCommentLocation(location)
      clearLocationComments()
    },
    [clearLocationComments],
  )
  const viewerListAvailable = artifact.showViewerListMetaEntry === true
  const viewerListReturnFocusRef = useRef<HTMLElement | null>(null)
  const viewerListOpen = state.openPanel === 'viewers'
  const viewerList = useViewerList({
    artifactId: artifact.id,
    open: viewerListOpen,
  })
  const changeViewerListOpen = useCallback(
    (open: boolean) => {
      if (!open) {
        dispatch({ type: 'panel-closed', panel: 'viewers' })
        return
      }
      viewerList.openFetch()
      openViewerPanel('viewers')
    },
    [openViewerPanel, viewerList.openFetch],
  )
  const handleViewerListEntrySelect = useCallback(
    (from: ViewerListOpenedFrom, returnFocusTo: HTMLElement | null) => {
      if (from === 'meta' && viewerListOpen) {
        dispatch({ type: 'panel-closed', panel: 'viewers' })
        return
      }
      viewerListReturnFocusRef.current = returnFocusTo ?? getActiveElement()
      viewerList.openFetch()
      openViewerPanel('viewers')
    },
    [openViewerPanel, viewerList.openFetch, viewerListOpen],
  )
  const initialExportPath = useMemo(
    () => defaultExportPath(artifact.entrypointPath, renderType),
    [artifact.entrypointPath, renderType],
  )
  const exportResetKey = `${artifact.id}:${artifact.currentVersionId ?? ''}:${initialExportPath}`
  const [frameExportState, setFrameExportState] = useState<{
    key: string
    path: string | null
  }>(() => ({ key: exportResetKey, path: null }))
  let currentFrameExportPath = frameExportState.path
  if (frameExportState.key !== exportResetKey) {
    currentFrameExportPath = null
    setFrameExportState({ key: exportResetKey, path: null })
  }
  const currentExportPath = currentFrameExportPath ?? initialExportPath
  const setFrameExportPath = useCallback(
    (path: string) => {
      setFrameExportState({ key: exportResetKey, path })
    },
    [exportResetKey],
  )

  const runExportAction = useCallback(
    async (
      action: 'copy' | 'download',
      run: (source: ExportSourceData) => Promise<void> | void,
    ): Promise<boolean> => {
      if (!exportSupported) {
        toast.error(t('toast.exportUnsupported'))
        return false
      }
      const fetched = await fetchExportSource(artifact.id, currentExportPath)
      if (!fetched.ok) {
        toast.error(
          fetched.reason === 'unsupported'
            ? t('toast.exportUnsupported')
            : t('toast.exportExtractFailed'),
        )
        return false
      }
      try {
        await run(fetched.data)
        return true
      } catch {
        toast.error(
          action === 'copy'
            ? t('toast.exportCopyFailed')
            : t('toast.exportExtractFailed'),
        )
        return false
      }
    },
    [artifact.id, currentExportPath, exportSupported, t],
  )

  const handleCopyMarkdown = useCallback(() => {
    void runExportAction('copy', async (source) => {
      const markdown = await resolveExportMarkdown(source)
      if (!markdown) {
        throw new Error('Markdown export failed')
      }
      await navigator.clipboard.writeText(markdown)
      toast.success(t('toast.exportCopied'))
    })
  }, [runExportAction, t])

  const handleDownloadMarkdown = useCallback(() => {
    void runExportAction('download', async (source) => {
      const file = await resolveMarkdownDownload(artifact.id, source)
      if (!file) {
        throw new Error('Markdown export failed')
      }
      downloadFile(file.fileName, file.content, file.type)
    })
  }, [artifact.id, runExportAction])

  const handleDownloadHtml = useCallback(() => {
    void runExportAction('download', async (source) => {
      const html = await resolveExportHtml(artifact.id, source)
      if (!html) {
        throw new Error('HTML export failed')
      }
      downloadFile(
        htmlDownloadFileName(source.fileName),
        html,
        'text/html;charset=utf-8',
      )
    })
  }, [artifact.id, runExportAction])

  useEffect(() => {
    if (!targetCommentId) return
    const params = new URLSearchParams(routerLocation.search)
    params.delete('comment')
    if (accessRequestId !== null) params.delete('access-request')
    navigate(
      {
        pathname: routerLocation.pathname,
        hash: latestViewerHash(),
        search: params.toString() ? `?${params.toString()}` : '',
      },
      { replace: true, preventScrollReset: true },
    )
  }, [
    routerLocation.pathname,
    routerLocation.search,
    navigate,
    accessRequestId,
    targetCommentId,
  ])

  const closeTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)
  const scheduleClosePanel = useCallback(() => {
    if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
    closeTimerRef.current = setTimeout(() => {
      dispatch({ type: 'panel-closed', panel: 'history' })
      closeTimerRef.current = null
    }, 1200)
  }, [])
  useEffect(
    () => () => {
      if (closeTimerRef.current) clearTimeout(closeTimerRef.current)
    },
    [],
  )

  const replaceVersion = useReplaceVersion(artifact.id, {
    expectedVersionId: artifact.currentVersionId,
    onSuccess: scheduleClosePanel,
  })

  const submitReplaceVersion = useCallback(
    async (files: File[]) => {
      const input: ReplaceVersionInput =
        replaceMode === 'static_site'
          ? { kind: 'static_site', files }
          : { kind: 'single', files }
      dispatch({ type: 'uploading-changed', uploading: true })
      try {
        await replaceVersion(input)
      } finally {
        dispatch({ type: 'uploading-changed', uploading: false })
      }
    },
    [replaceMode, replaceVersion],
  )

  useViewerFileDrag({
    enabled: canReplaceCurrentFile && !state.uploading,
    onFilesEntered: () => {
      comments.changePanelOpen(false)
      dispatch({ type: 'file-drag-entered' })
    },
    onDragFinished: () => {
      dispatch({ type: 'drop-finished' })
    },
  })

  const currentVersionParams = new URLSearchParams(routerLocation.search)
  currentVersionParams.delete('version')
  const currentVersionHref = `${routerLocation.pathname}${
    currentVersionParams.toString() ? `?${currentVersionParams}` : ''
  }`

  const handleFiles = (files: FileList | File[]) => {
    const list = Array.from(files)
    if (list.length === 0) {
      toast.error(t('upload.error.missingFile'))
      return
    }
    void submitReplaceVersion(list)
  }

  const handleDrop = (dataTransfer: DataTransfer) => {
    if (replaceMode === 'static_site') {
      const fallbackFiles = Array.from(dataTransfer.files)
      void filesFromDrop(dataTransfer).then(handleFiles, () =>
        fallbackFiles.length > 0
          ? handleFiles(fallbackFiles)
          : toast.error(t('upload.error.dropReadFailed')),
      )
      return
    }
    handleFiles(dataTransfer.files)
  }

  const showLatestVersion = () => {
    if (!canViewHistory) viewerRef.current?.focus({ preventScroll: true })
    latestVersion.clearNewerVersion()
    revalidator.revalidate()
  }

  const bodyHref = viewerBodyHref(artifact, sandboxUrl, renderType, linkSafety)

  return {
    bodyHref,
    artifact: artifactForChrome,
    viewerRef,
    showLatestVersion,
    user,
    renderType,
    sandboxUrl,
    bundlePaths,
    fallbackToIndex,
    children,
    appOrigin,
    analyticsMode,
    linkSafety,
    state,
    dispatch,
    diagnosticsAccess,
    canReplaceFile: canReplaceCurrentFile,
    canViewHistory,
    isHistoricalVersion,
    exportActions:
      user && exportSupported
        ? {
            copyMarkdown: handleCopyMarkdown,
            downloadHtml: handleDownloadHtml,
            downloadMarkdown: handleDownloadMarkdown,
          }
        : null,
    currentVersionHref,
    frameTitle,
    historyReturnFocusRef,
    openViewerPanel,
    closeAccessRequests,
    latestVersion,
    comments,
    textAnchorsEnabled,
    commentsEnabled,
    newThreadComposerEnabled,
    commentLocationsShown,
    pdfPageBridge,
    revalidator,
    replaceMode,
    viewerListAvailable,
    viewerList,
    viewerListReturnFocusRef,
    changeViewerListOpen,
    handleViewerListEntrySelect,
    submitReplaceVersion,
    handleDrop,
    setFrameExportPath,
    handleCommentLocationChange,
  }
}

type ViewerShellController = ReturnType<typeof useViewerShellController>

export function mergeLiveViewCount(
  current: { artifactId: string; viewCount: number },
  artifact: { id: string; viewCount: number },
  nextViewCount: number,
): { artifactId: string; viewCount: number } {
  const displayedViewCount =
    current.artifactId === artifact.id
      ? Math.max(current.viewCount, artifact.viewCount)
      : artifact.viewCount
  if (nextViewCount < displayedViewCount) {
    return { artifactId: artifact.id, viewCount: displayedViewCount }
  }
  return { artifactId: artifact.id, viewCount: nextViewCount }
}

function ViewerShellView(controller: ViewerShellController) {
  const {
    bodyHref,
    artifact,
    viewerRef,
    showLatestVersion,
    user,
    renderType,
    sandboxUrl,
    bundlePaths,
    fallbackToIndex,
    children,
    state,
    dispatch,
    canReplaceFile,
    diagnosticsAccess,
    canViewHistory,
    isHistoricalVersion,
    exportActions,
    currentVersionHref,
    frameTitle,
    historyReturnFocusRef,
    openViewerPanel,
    closeAccessRequests,
    latestVersion,
    comments,
    textAnchorsEnabled,
    commentsEnabled,
    newThreadComposerEnabled,
    commentLocationsShown,
    replaceMode,
    viewerListAvailable,
    viewerList,
    viewerListReturnFocusRef,
    changeViewerListOpen,
    handleViewerListEntrySelect,
    submitReplaceVersion,
    handleDrop,
    setFrameExportPath,
    handleCommentLocationChange,
    appOrigin,
    analyticsMode,
    linkSafety,
  } = controller

  const { t } = useT()
  const collapseToggleRef = useRef<HTMLButtonElement | null>(null)
  const transcript = useTranscriptEntry(controller)

  return (
    <div
      ref={viewerRef}
      role="region"
      aria-label={frameTitle}
      tabIndex={-1}
      className="bg-surface-warm fixed inset-x-0 top-0 bottom-[var(--consent-banner-height)] flex flex-col overflow-hidden overscroll-none [:root:active-view-transition_&]:bg-transparent"
    >
      <ViewerChrome
        bodyHref={bodyHref}
        artifact={artifact}
        user={user}
        linkOrigin={linkSafety ? { shareableId: artifact.id } : null}
        renderType={renderType}
        appOrigin={appOrigin}
        analyticsMode={analyticsMode}
        onHistoryOpenChange={(open, options) => {
          if (!open) {
            dispatch({ type: 'panel-closed', panel: 'history' })
            return
          }
          historyReturnFocusRef.current =
            options?.returnFocusTo ?? getActiveElement()
          openViewerPanel('history')
        }}
        commentCount={comments.totalCount}
        presence={comments.presence}
        onCommentsOpen={commentsEnabled ? comments.openPanel : undefined}
        onTranscriptOpen={transcript.onEntrySelect}
        transcriptOpen={transcript.open}
        viewerListOpen={state.openPanel === 'viewers'}
        onViewerListEntrySelect={
          viewerListAvailable ? handleViewerListEntrySelect : undefined
        }
        versionSkill={artifact.displayedVersionSkill}
        accessRequestsOpen={state.openPanel === 'access-requests'}
        onAccessRequestsOpenChange={(open) => {
          if (open) openViewerPanel('access-requests')
          else closeAccessRequests()
        }}
        collapsible={sandboxUrl !== null}
        collapsed={state.chromeCollapsed}
        collapseToggleRef={collapseToggleRef}
        onCollapsedChange={(collapsed) => {
          dispatch({ type: 'chrome-collapsed-changed', collapsed })
        }}
        onCopyMarkdown={exportActions?.copyMarkdown}
        onDownloadHtml={exportActions?.downloadHtml}
        onDownloadMarkdown={exportActions?.downloadMarkdown}
      />
      {isHistoricalVersion ? (
        <HistoricalVersionBanner
          artifact={artifact}
          currentVersionHref={currentVersionHref}
        />
      ) : null}
      <ViewerBodyArea besideTranscript={transcript.open}>
        <ViewerBody {...controller} />
      </ViewerBodyArea>
      <VersionWidget
        retention={{
          limit: artifact.retainVersions ?? null,
          publisherManaged: artifact.publisherManaged,
          extraProtectedCurrentVersion: artifact.extraProtectedCurrentVersion,
          editable: artifact.canChangeRetention === true,
        }}
        canViewHistory={canViewHistory}
        hidden={state.chromeCollapsed}
        versions={artifact.versions ?? []}
        skill={artifact.displayedVersionSkill}
        artifactId={artifact.id}
        appOrigin={appOrigin}
        canReplaceFile={canReplaceFile}
        onSubmit={canReplaceFile ? submitReplaceVersion : undefined}
        replaceMode={replaceMode}
        uploading={state.uploading}
        hasNewerVersion={latestVersion.hasNewerVersion}
        onShowLatest={showLatestVersion}
        onOpenHistory={(returnFocusTo) => {
          historyReturnFocusRef.current = returnFocusTo ?? getActiveElement()
          openViewerPanel('history')
        }}
        revisitContext={artifact.revisitContext}
        onCommentsOpen={commentsEnabled ? comments.openPanel : undefined}
      />
      {canViewHistory ? (
        <ViewerHistoryPanel
          artifact={artifact}
          state={state}
          onOpen={() => openViewerPanel('history')}
          onClose={() => dispatch({ type: 'panel-closed', panel: 'history' })}
          canReplaceFile={canReplaceFile}
          submitReplaceVersion={submitReplaceVersion}
          replaceMode={replaceMode}
          historyReturnFocusRef={historyReturnFocusRef}
          collapseToggleRef={collapseToggleRef}
        />
      ) : null}
      {textAnchorsEnabled ? (
        <ViewerTextComments artifact={artifact} comments={comments} />
      ) : null}
      {commentsEnabled && user ? (
        <ViewerCommentPanel
          artifact={artifact}
          user={user}
          state={state}
          comments={comments}
          newThreadComposerEnabled={newThreadComposerEnabled}
          commentLocationsShown={commentLocationsShown}
          collapsedFallbackRef={collapseToggleRef}
        />
      ) : null}
      <TranscriptPanel
        meeting={artifact.meeting}
        open={transcript.open}
        onOpenChange={transcript.changeOpen}
        returnFocusRef={transcript.returnFocusRef}
        topbarCollapsed={state.chromeCollapsed}
      />
      {viewerListAvailable && user ? (
        <ViewerListPanel
          open={state.openPanel === 'viewers'}
          onOpenChange={changeViewerListOpen}
          rows={viewerList.rows}
          totalViewers={viewerList.totalViewers}
          status={viewerList.status}
          loadingMore={viewerList.loadingMore}
          nextCursor={viewerList.nextCursor}
          onLoadMore={viewerList.loadMore}
          onRetry={viewerList.retry}
          returnFocusRef={viewerListReturnFocusRef}
          closeReason={state.viewerListCloseReason}
          skipReturnFocus={state.chromeCollapsed}
          topbarCollapsed={state.chromeCollapsed}
        />
      ) : null}
    </div>
  )
}

function ViewerCommentPanel({
  artifact,
  user,
  state,
  comments,
  newThreadComposerEnabled,
  commentLocationsShown,
  collapsedFallbackRef,
}: Pick<
  ViewerShellController,
  | 'artifact'
  | 'state'
  | 'comments'
  | 'newThreadComposerEnabled'
  | 'commentLocationsShown'
> & {
  user: NonNullable<ViewerShellController['user']>
  collapsedFallbackRef: { current: HTMLButtonElement | null }
}) {
  return (
    <CommentLocationsContext value={commentLocationsShown}>
      <CommentPanel
        key={artifact.id}
        shareableId={artifact.id}
        viewerUserId={user.id}
        threads={comments.panelThreads}
        onThreadsChange={comments.replaceThreads}
        isCurrentShareableId={comments.isCurrentArtifactId}
        open={state.openPanel === 'comments'}
        onOpenChange={comments.changePanelOpen}
        targetFetchFailed={comments.targetFetchFailed}
        onRetryTarget={comments.retryTargetFetch}
        targetThreadId={comments.state.targetThreadId}
        targetThreadScroll={comments.state.targetThreadScroll}
        onThreadNavigate={(thread) =>
          comments.targetThread(thread.id, { scroll: 'start' })
        }
        returnFocusRef={comments.returnFocusRef}
        collapsedFallbackRef={collapsedFallbackRef}
        requestedFilter={comments.requestedFilter}
        focusTargetOnOpen={comments.focusTargetOnOpen}
        onTargetFocusConsumed={comments.consumeTargetFocus}
        newCommentMessages={artifact.revisitContext?.newCommentMessages}
        topbarCollapsed={state.chromeCollapsed}
        showNewThreadComposer={newThreadComposerEnabled}
      />
    </CommentLocationsContext>
  )
}

function useTranscriptEntry({
  artifact,
  state,
  dispatch,
  openViewerPanel,
}: ViewerShellController) {
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const open = state.openPanel === 'transcript'
  const changeOpen = (next: boolean) =>
    next
      ? openViewerPanel('transcript')
      : dispatch({ type: 'panel-closed', panel: 'transcript' })
  const toggle = (returnFocusTo?: HTMLElement | null) => {
    returnFocusRef.current = returnFocusTo ?? null
    changeOpen(!open)
  }
  return {
    open,
    changeOpen,
    returnFocusRef,
    onEntrySelect: artifact.meeting ? toggle : undefined,
  }
}

function ViewerBodyArea({
  besideTranscript,
  children,
}: {
  besideTranscript: boolean
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        'flex min-h-0 flex-auto flex-col',
        besideTranscript && 'sheet:mr-(--width-version-panel)',
      )}
    >
      {children}
    </div>
  )
}

function viewerCapabilities(
  artifact: ViewerShellProps['artifact'],
  user: ViewerShellProps['user'],
  renderType: ViewerShellProps['renderType'],
) {
  const diagnosticsAccess: 'editor' | 'viewer' =
    user !== null &&
    ((artifact.canChangeVisibility === true && user.id === artifact.ownerId) ||
      artifact.canReplaceFile === true)
      ? 'editor'
      : 'viewer'
  const canReplaceFile = user !== null && artifact.canReplaceFile === true
  const isHistoricalVersion = artifact.isHistoricalVersion === true
  const canReplaceCurrentFile = canReplaceFile && !isHistoricalVersion
  const canViewHistory = user !== null
  const replaceMode: 'single' | 'static_site' =
    renderType === 'static_site' ? 'static_site' : 'single'
  const commentsEnabled =
    user !== null &&
    !isHistoricalVersion &&
    artifactSupportsComments(renderType)
  const newThreadComposerEnabled =
    renderType === 'static_site' ||
    renderType === 'pdf' ||
    renderType === 'video'
  const commentLocationsShown = renderType === 'static_site'
  const exportSupported =
    !isHistoricalVersion && artifactSupportsExport(renderType)
  return {
    diagnosticsAccess,
    canReplaceFile,
    isHistoricalVersion,
    canReplaceCurrentFile,
    canViewHistory,
    replaceMode,
    commentsEnabled,
    newThreadComposerEnabled,
    commentLocationsShown,
    exportSupported,
  }
}

function viewerBodyHref(
  artifact: ViewerShellProps['artifact'],
  sandboxUrl: ViewerShellProps['sandboxUrl'],
  renderType: ViewerShellProps['renderType'],
  linkSafety: ViewerShellProps['linkSafety'],
) {
  const displayedBodyVersion =
    artifact.displayedVersionId ?? artifact.currentVersionId
  const bodyHref =
    sandboxUrl &&
    new URL(sandboxUrl).pathname !== DELIVERY_UNAVAILABLE_PATH &&
    (renderType === 'html' ||
      renderType === 'md' ||
      renderType === 'pdf' ||
      renderType === 'video' ||
      renderType === 'static_site') &&
    !linkSafety?.lowTrust &&
    displayedBodyVersion
      ? `/a/${encodeURIComponent(artifact.id)}/body?version=${encodeURIComponent(displayedBodyVersion)}`
      : undefined

  return bodyHref
}

function ViewerBody({
  sandboxUrl,
  artifact,
  renderType,
  diagnosticsAccess,
  frameTitle,
  textAnchorsEnabled,
  bundlePaths,
  fallbackToIndex,
  comments,
  linkSafety,
  setFrameExportPath,
  handleCommentLocationChange,
  canReplaceFile,
  state,
  dispatch,
  handleDrop,
  children,
}: Pick<
  ViewerShellController,
  | 'sandboxUrl'
  | 'artifact'
  | 'renderType'
  | 'diagnosticsAccess'
  | 'frameTitle'
  | 'textAnchorsEnabled'
  | 'bundlePaths'
  | 'fallbackToIndex'
  | 'comments'
  | 'linkSafety'
  | 'setFrameExportPath'
  | 'handleCommentLocationChange'
  | 'canReplaceFile'
  | 'state'
  | 'dispatch'
  | 'handleDrop'
  | 'children'
>) {
  return sandboxUrl ? (
    <SandboxFrame
      entrypointPath={artifact.entrypointPath}
      renderType={renderType}
      canViewEnvironmentDiagnostics={diagnosticsAccess === 'editor'}
      key={`${artifact.id}:${artifact.displayedVersionId ?? artifact.currentVersionId ?? ''}:${renderType ?? ''}`}
      shareableId={artifact.id}
      versionId={artifact.displayedVersionId ?? artifact.currentVersionId ?? ''}
      url={sandboxUrl}
      name={frameTitle}
      mermaidEnabled={renderType === 'md'}
      textAnchorsEnabled={textAnchorsEnabled}
      linkNavigationMode={
        renderType ? linkNavigationModeFor(renderType) : 'document'
      }
      bundlePaths={bundlePaths}
      fallbackToIndex={fallbackToIndex}
      commentThreads={comments.state.threads}
      onAnchorResolutions={comments.applyAnchorResolutions}
      onAnchorCheckingChange={comments.setAnchorCheckingAvailable}
      targetThreadId={comments.state.targetThreadId}
      targetRequest={comments.state.targetThreadRequest}
      highlightThreadId={
        comments.state.overlay.kind === 'inline-thread'
          ? comments.state.overlay.threadId
          : comments.state.targetThreadId
      }
      followsAppTheme={renderType === 'md'}
      lowTrust={linkSafety?.lowTrust === true}
      onTextSelection={(selection) => {
        if (!textAnchorsEnabled) return
        comments.startTextSelection(selection)
      }}
      onTextSelectionClear={() => {
        if (!textAnchorsEnabled) return
        comments.clearPendingTextAnchor()
      }}
      onThreadSelect={(threadId, rect) => {
        if (!textAnchorsEnabled) return
        comments.openInlineThread(threadId, rect)
      }}
      onOutsidePointerDown={() => {
        if (!textAnchorsEnabled) return
        comments.closeInlinePopover()
        comments.clearPendingTextAnchor()
      }}
      onFramePathChange={
        renderType === 'static_site' ? setFrameExportPath : undefined
      }
      onCommentLocationChange={handleCommentLocationChange}
      sandboxPermissions="allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads"
    >
      {artifact.text ? (
        <ArtifactTextFallback artifactId={artifact.id} text={artifact.text} />
      ) : null}
      {canReplaceFile && !state.uploading && state.dropCatcherVisible ? (
        <DropCatcher
          active={state.dropActive}
          onActiveChange={(active) =>
            dispatch({ type: 'drop-active-changed', active })
          }
          onFinish={() => dispatch({ type: 'drop-finished' })}
          onDrop={handleDrop}
        />
      ) : null}
    </SandboxFrame>
  ) : (
    children
  )
}

function ViewerTextComments({
  artifact,
  comments,
}: Pick<ViewerShellController, 'artifact' | 'comments'>) {
  const { overlay } = comments.state
  const inlineThreadId =
    overlay.kind === 'inline-thread' ? overlay.threadId : null
  return (
    <>
      {overlay.kind === 'selection' && !overlay.composerOpen ? (
        <TextSelectionCommentChip
          key={`chip:${pendingAnchorKey(overlay.anchor)}`}
          anchor={overlay.anchor}
          onStart={comments.openPendingComposer}
          onDismiss={comments.clearPendingTextAnchor}
        />
      ) : null}
      {overlay.kind === 'selection' && overlay.composerOpen ? (
        <TextSelectionCommentPopover
          key={`selection:${pendingAnchorKey(overlay.anchor)}`}
          shareableId={artifact.id}
          anchor={overlay.anchor}
          isCurrentShareableId={comments.isCurrentArtifactId}
          onThreadsChange={comments.replaceThreads}
          onClose={comments.clearPendingTextAnchor}
        />
      ) : null}
      <InlineCommentPopover
        key={`thread:${inlineThreadId ?? 'none'}`}
        shareableId={artifact.id}
        thread={
          inlineThreadId
            ? (comments.state.threads.find(
                (thread) => thread.id === inlineThreadId,
              ) ?? null)
            : null
        }
        rect={overlay.kind === 'inline-thread' ? overlay.rect : null}
        isCurrentShareableId={comments.isCurrentArtifactId}
        onThreadsChange={comments.replaceThreads}
        onClose={comments.closeInlinePopover}
        onOpenConversation={(threadId) => {
          comments.targetThread(threadId, { scroll: 'start' })
        }}
      />
    </>
  )
}

function latestVersionOptions(
  artifact: ViewerShellProps['artifact'],
  user: ViewerShellProps['user'],
  isHistoricalVersion: boolean,
  liveAvailable: boolean,
) {
  return {
    lookupUrl:
      !isHistoricalVersion &&
      artifact.currentVersionId &&
      (user ||
        (artifact.visibility === 'link' &&
          !artifact.linkExpired &&
          !artifact.linkSuspended))
        ? `/api/shareables/${encodeURIComponent(artifact.id)}/${user ? 'versions' : 'current-version'}`
        : null,
    currentVersionId: isHistoricalVersion
      ? null
      : (artifact.currentVersionId ?? null),
    liveAvailable,
  }
}

function viewerCommentContext(
  artifact: ViewerShellProps['artifact'],
  user: ViewerShellProps['user'],
  renderType: ViewerShellProps['renderType'],
  commentLocation: string | null,
) {
  return {
    currentUserId: user?.id ?? null,
    currentVersionId: artifact.currentVersionId ?? null,
    initialThreads: artifact.comments ?? emptyCommentThreads,
    entryNewCommentMessages: artifact.revisitContext?.newCommentMessages,
    commentLocation: renderType === 'static_site' ? commentLocation : undefined,
  }
}

function HistoricalVersionBanner({
  artifact,
  currentVersionHref,
}: Pick<ViewerShellController, 'artifact' | 'currentVersionHref'>) {
  const { t } = useT()
  return (
    <div className="border-border bg-background flex min-h-11 items-center justify-between gap-3 border-b px-3 py-2 text-sm">
      <strong>
        {t('history.viewingVersion', {
          version: `v${artifact.displayedVersionOrdinal ?? '-'}`,
        })}
      </strong>
      <Link
        to={currentVersionHref}
        preventScrollReset
        className="text-link font-medium no-underline hover:underline"
      >
        {t('history.backToCurrent')}
      </Link>
    </div>
  )
}
