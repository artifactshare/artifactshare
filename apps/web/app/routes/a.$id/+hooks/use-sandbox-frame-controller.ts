import {
  useCallback,
  useEffect,
  useEffectEvent,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react'
import { useViewTransitionState } from 'react-router'
import { toast } from 'sonner'
import {
  commentLocationFromUrl,
  commentLocationHref,
  isCommentLocationServed,
} from '@artifactshare/viewer-kit/reporter/comment-location'
import { useLatestRef } from '~/hooks/use-latest-ref'
import { useT } from '~/hooks/use-t'
import { type CommentThreadView } from '~/lib/comments'
import {
  SANDBOX_HELLO_MESSAGE,
  SANDBOX_READY_CHECK_MESSAGE,
  acceptSandboxToken,
  canUseOsHandler,
  createSandboxChallenge,
  ensureSandboxChallenge,
  parseTextLocus,
  PARENT_MESSAGE_SOURCE,
  type AnchorResolutionMessage,
  type CspViolationMessage,
  type LinkClickedMessage,
  type TextSelectionMessage,
} from '~/lib/csp-reporter'
import { APEX_HOST, WWW_HOST } from '~/lib/hosts'
import { t as translate, tPlural as translatePlural } from '~/lib/i18n'
import {
  SANDBOX_PROBE_MARKER,
  SANDBOX_PROBE_PATH,
} from '~/lib/sandbox-block-report'
import {
  classifySandboxProbeResponse,
  shouldAcceptNavigationResult,
  shouldAttemptAutomaticRecovery,
  shouldReportBlock,
  type SandboxLoadState,
} from '~/lib/sandbox-frame-state'
import {
  sandboxExternalLinkPolicyMessage,
  sandboxMessageFromFrame,
} from '~/lib/sandbox-frame-message'
import {
  classifyViewerLinkNavigation,
  continueExternalNavigation,
  externalNavigationDecision,
  hasBrowserUserActivation,
  type LinkNavigationMode,
} from '~/lib/viewer-navigation'
import { createViewerHashSync } from '~/lib/viewer-hash'
import { normalizeStaticSiteFramePath } from '../+components/export-actions'
import { renderMermaidRequest } from '../+components/mermaid-render-request'
import { refreshSandboxFrameUrl } from '../+components/sandbox-frame-url'
import { retainCspViolation } from '../+components/csp-violation-retention'
import { type PendingTextAnchor } from '../+components/viewer-comment-types'
import { useSandboxAnchorChecking } from './use-sandbox-anchor-checking'
import { useSandboxAnchorResolutions } from './use-sandbox-anchor-resolutions'
import { useSandboxCommentJump } from './use-sandbox-comment-jump'
import { useSandboxFrameFocus } from './use-sandbox-frame-focus'
import {
  useSandboxFrameSession,
  type PendingJump,
} from './use-sandbox-frame-session'
import { useSandboxLiveness } from './use-sandbox-liveness'
import { useSandboxPdfPage } from './use-sandbox-pdf-page'
import { useSandboxViewerPreferences } from './use-sandbox-viewer-preferences'

type CspViolationEntry = CspViolationMessage & { id: string }

type ExternalNavigationAction = Extract<
  ReturnType<typeof classifyViewerLinkNavigation>,
  { kind: 'open-external' }
>

const AUTOMATIC_RECOVERY_ATTEMPT_LIMIT = 1
const BLOCK_REPORT_DELAY_MS = 50
const PROBE_TIMEOUT_MS = 3000
const STATIC_SITE_AUTH_LIFETIME_MS = 9 * 60 * 1000

export type SandboxFrameProps = {
  entrypointPath?: string | null
  renderType: string | null
  canViewEnvironmentDiagnostics: boolean
  shareableId: string
  versionId: string
  url: string
  name: string
  mermaidEnabled: boolean
  textAnchorsEnabled: boolean
  linkNavigationMode: LinkNavigationMode
  bundlePaths: ReadonlyArray<string>
  fallbackToIndex: boolean
  commentThreads: ReadonlyArray<CommentThreadView>
  targetThreadId: string | null
  targetRequest?: number
  highlightThreadId: string | null
  followsAppTheme: boolean
  lowTrust?: boolean
  onAnchorCheckingChange?: (available: boolean) => void
  onAnchorResolutions?: (results: AnchorResolutionMessage['results']) => void
  onTextSelection: (selection: PendingTextAnchor) => void
  onTextSelectionClear: () => void
  onThreadSelect: (threadId: string, rect: TextSelectionMessage['rect']) => void
  onOutsidePointerDown: () => void
  onFramePathChange?: (path: string) => void
  onCommentLocationChange?: (location: string | null) => void
  sandboxPermissions: 'allow-scripts allow-same-origin allow-popups allow-popups-to-escape-sandbox allow-downloads'
  children?: ReactNode
}

type MediaPermissions = 'off' | 'requested' | 'dismissed' | 'enabled'

export type SandboxFrameController = {
  mediaPermissions: MediaPermissions
  enableMediaPermissions: () => void
  dismissMediaPermissions: () => void
  violations: ReadonlyArray<CspViolationEntry>
  loadState: SandboxLoadState
  retryFailed: boolean
  frameUrl: string
  frameSourceChanged: boolean
  frameInstance: number
  isTransitioning: boolean
  frameRef: RefObject<HTMLIFrameElement | null>
  primaryActionRef: RefObject<HTMLButtonElement | null>
  handleFrameLoad: () => void
  retry: () => void
  pendingExternalNavigation: ExternalNavigationAction | null
  cancelExternalNavigation: () => void
  continueExternalNavigation: () => void
}

// The frame's URL, how far that URL has got, and what it reported are one
// state: every navigation moves all three together. Keeping them in one
// reducer means a navigation is a single dispatch naming what it is, instead
// of three setters whose agreement a reader has to check at each call site.
type FrameState = {
  url: string
  changed: boolean
  loadState: SandboxLoadState
  retryFailed: boolean
  violations: CspViolationEntry[]
}

type FrameAction =
  // A different document. Its predecessor's violations do not describe it.
  | { type: 'navigate'; url: string }
  // The same document behind a freshly signed URL, so its violations stand.
  | { type: 'reload'; url: string }
  | { type: 'load-state'; loadState: Exclude<SandboxLoadState, 'paused'> }
  | { type: 'paused'; retryFailed: boolean }
  | {
      type: 'violations'
      retain: (current: CspViolationEntry[]) => CspViolationEntry[]
    }

// Each case returns the current state unchanged when nothing moved, so React
// bails out of the render exactly where the separate setters used to.
function frameReducer(current: FrameState, action: FrameAction): FrameState {
  switch (action.type) {
    case 'navigate':
      return {
        url: action.url,
        changed: true,
        loadState: 'loading',
        retryFailed: false,
        violations: [],
      }
    case 'reload':
      return {
        ...current,
        url: action.url,
        changed: true,
        loadState: 'loading',
        retryFailed: false,
      }
    case 'load-state':
      return current.loadState === action.loadState && !current.retryFailed
        ? current
        : { ...current, loadState: action.loadState, retryFailed: false }
    case 'paused':
      return current.loadState === 'paused' &&
        current.retryFailed === action.retryFailed
        ? current
        : { ...current, loadState: 'paused', retryFailed: action.retryFailed }
    case 'violations': {
      const violations = action.retain(current.violations)
      return violations === current.violations
        ? current
        : { ...current, violations }
    }
  }
}

function addFrameOffset(
  rect: TextSelectionMessage['rect'],
  frameRect: DOMRect,
): TextSelectionMessage['rect'] {
  return {
    top: rect.top + frameRect.top,
    left: rect.left + frameRect.left,
    width: rect.width,
    height: rect.height,
  }
}

export function useSandboxFrameController({
  renderType,
  entrypointPath,
  shareableId,
  versionId,
  url,
  mermaidEnabled,
  textAnchorsEnabled,
  linkNavigationMode,
  bundlePaths,
  fallbackToIndex,
  commentThreads,
  targetThreadId,
  targetRequest = 0,
  highlightThreadId,
  onTextSelection,
  onAnchorResolutions,
  onAnchorCheckingChange,
  onTextSelectionClear,
  onThreadSelect,
  onOutsidePointerDown,
  onFramePathChange,
  onCommentLocationChange,
  lowTrust = false,
}: SandboxFrameProps): SandboxFrameController {
  const { locale } = useT()
  const session = useSandboxFrameSession()
  const [pendingExternalNavigation, setPendingExternalNavigation] =
    useState<ExternalNavigationAction | null>(null)
  const [frameState, dispatchFrame] = useReducer(
    frameReducer,
    url,
    (initial): FrameState => ({
      url:
        initial + (typeof window === 'undefined' ? '' : window.location.hash),
      changed: false,
      loadState: 'loading',
      retryFailed: false,
      violations: [],
    }),
  )
  const { url: frameUrl, loadState, violations } = frameState
  const [probeCycle, restartProbeCycle] = useReducer(
    (current: number) => current + 1,
    0,
  )
  const [frameInstance, restartFrameInstance] = useReducer(
    (current: number) => current + 1,
    0,
  )
  const mediaKey = `${shareableId}:${versionId}`
  const [media, setMedia] = useState<{
    key: string
    permissions: Exclude<MediaPermissions, 'off'>
  } | null>(null)
  const mediaPermissions = media?.key === mediaKey ? media.permissions : 'off'
  const isTransitioning = useViewTransitionState(`/a/${shareableId}`)
  const frameRef = useRef<HTMLIFrameElement | null>(null)
  const reportedGenerationRef = useRef<number | null>(null)
  const reportTimerRef = useRef<number | null>(null)
  const mermaidRenderChallengeRef = useRef<string | null>(null)
  const [hashSync] = useState(createViewerHashSync)
  useEffect(() => () => hashSync.clear(), [hashSync])
  const trustedMessageOrigin = new URL(frameUrl).origin

  const commentLabels = useMemo(
    () => ({
      openOne: translatePlural(locale, 'comments.highlightOpen', 1),
      openOther: translate(locale, 'comments.highlightOpenOther', { n: '{n}' }),
      resolvedOne: translatePlural(locale, 'comments.highlightResolved', 1),
      resolvedOther: translate(locale, 'comments.highlightResolvedOther', {
        n: '{n}',
      }),
    }),
    [locale],
  )
  const linkToastMessages = useMemo(
    () => ({
      recoveryFailed: translate(locale, 'toast.linkRecoveryFailed'),
      blocked: translate(locale, 'toast.linkBlocked'),
      unavailableInDocument: translate(
        locale,
        'toast.linkUnavailableInDocument',
      ),
    }),
    [locale],
  )
  const locationScoped = renderType === 'static_site'
  const servedFiles = useMemo(() => new Set(bundlePaths), [bundlePaths])
  const servedLocation = useCallback(
    (location: string | null) =>
      location &&
      isCommentLocationServed(location, servedFiles, fallbackToIndex)
        ? location
        : null,
    [servedFiles, fallbackToIndex],
  )
  const [reportedLocation, setReportedLocation] = useState<{
    frameUrl: string
    frameInstance: number
    location: string | null
  } | null>(null)
  const commentLocation = useMemo(() => {
    if (!locationScoped)
      return normalizeStaticSiteFramePath(new URL(frameUrl).pathname)
    if (
      reportedLocation?.frameUrl === frameUrl &&
      reportedLocation.frameInstance === frameInstance
    )
      return reportedLocation.location
    const parsed = new URL(frameUrl)
    return servedLocation(
      commentLocationFromUrl(parsed.pathname, parsed.hash, fallbackToIndex),
    )
  }, [
    locationScoped,
    frameUrl,
    frameInstance,
    reportedLocation,
    servedLocation,
    fallbackToIndex,
  ])
  const recoveryDestination = useMemo(() => {
    const parsed = new URL(frameUrl)
    const href =
      locationScoped &&
      commentLocation &&
      commentLocation !==
        commentLocationFromUrl(parsed.pathname, parsed.hash, fallbackToIndex)
        ? commentLocationHref(commentLocation, fallbackToIndex)
        : null
    return href ? new URL(href, parsed.origin).href : frameUrl
  }, [locationScoped, commentLocation, frameUrl, fallbackToIndex])
  const recoveryDestinationRef = useLatestRef(recoveryDestination)
  const parentLocationRef = useRef<string | null | undefined>(undefined)
  const highlights = useMemo(
    () =>
      commentThreads.flatMap((thread) => {
        const subject = thread.subject
        if (subject.kind !== 'text') return []
        if (locationScoped && subject.targetPath !== commentLocation) return []
        return {
          ...subject,
          threadId: thread.id,
          status: thread.status,
          target: thread.id === highlightThreadId,
          count: thread.messageCount,
        }
      }),
    [commentThreads, highlightThreadId, locationScoped, commentLocation],
  )

  const { acceptMessage: acceptAnchorResolutions, markJumpUnavailable } =
    useSandboxAnchorResolutions({
      session,
      shareableId,
      versionId,
      frameUrl,
      frameInstance,
      commentLocation,
      locationScoped,
      commentThreads,
      onAnchorResolutions,
    })

  const {
    primaryActionRef,
    focusFrame,
    offerInitialFocus,
    noteFrameAnswered,
    requestFocusAfterRetry,
    focusAfterRetryRequested,
    focusFrameAfterRetry,
  } = useSandboxFrameFocus({
    frameRef,
    loadState,
    isTransitioning,
    startsWithCommentTarget: targetThreadId !== null,
  })

  useSandboxAnchorChecking({ url, loadState, onAnchorCheckingChange })

  const reportBlock = useCallback(
    (failureType: 'forbidden' | 'network-error' | 'timeout') => {
      const generation = session.navigationId.current
      if (!shouldReportBlock(reportedGenerationRef.current, generation)) return
      const timer = window.setTimeout(() => {
        reportTimerRef.current = null
        if (generation !== session.navigationId.current) return
        if (!shouldReportBlock(reportedGenerationRef.current, generation))
          return
        reportedGenerationRef.current = generation
        void fetch(
          `/api/shareables/${encodeURIComponent(shareableId)}/sandbox-block-report`,
          {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({
              artifactId: shareableId,
              failureType,
              confirmedAt: new Date().toISOString(),
            }),
          },
        ).catch(() => undefined)
      }, BLOCK_REPORT_DELAY_MS)
      reportTimerRef.current = timer
    },
    [session, shareableId],
  )

  const probe = useCallback(
    async (generation: number) => {
      const origin = new URL(frameUrl).origin
      const controller = new AbortController()
      const timeout = window.setTimeout(
        () => controller.abort(),
        PROBE_TIMEOUT_MS,
      )
      try {
        const response = await fetch(origin + SANDBOX_PROBE_PATH, {
          credentials: 'omit',
          signal: controller.signal,
        })
        const marker = response.headers.get('X-ArtifactShare-Sandbox-Probe')
        const body = response.ok ? await response.text() : ''
        if (
          !shouldAcceptNavigationResult(
            generation,
            session.navigationId.current,
          )
        )
          return
        const outcome = classifySandboxProbeResponse(
          response.status,
          marker,
          body,
          SANDBOX_PROBE_MARKER,
        )
        if (outcome === 'reachable') {
          if (
            !shouldAttemptAutomaticRecovery(
              session.automaticRecoveryAttempts.current,
              AUTOMATIC_RECOVERY_ATTEMPT_LIMIT,
            )
          ) {
            dispatchFrame({
              type: 'paused',
              retryFailed: focusAfterRetryRequested(),
            })
            return
          }
          session.automaticRecoveryAttempts.current += 1
          session.destination.current += 1
          dispatchFrame({ type: 'load-state', loadState: 'resuming' })
          const next = await refreshSandboxFrameUrl(
            shareableId,
            versionId,
            frameUrl,
            {
              getHash: hashSync.latest,
              getTargetUrl: () => recoveryDestinationRef.current,
            },
          )
          if (
            !shouldAcceptNavigationResult(
              generation,
              session.navigationId.current,
            )
          )
            return
          if (next) {
            session.token.current = null
            session.challenge.current = createSandboxChallenge()
            dispatchFrame({ type: 'reload', url: next })
            restartFrameInstance()
          } else {
            dispatchFrame({
              type: 'paused',
              retryFailed: focusAfterRetryRequested(),
            })
          }
        } else if (outcome === 'forbidden') {
          dispatchFrame({ type: 'load-state', loadState: 'blocked' })
          reportBlock('forbidden')
        } else {
          dispatchFrame({ type: 'load-state', loadState: 'blocked' })
          reportBlock('network-error')
        }
      } catch (error) {
        if (
          !shouldAcceptNavigationResult(
            generation,
            session.navigationId.current,
          )
        )
          return
        dispatchFrame({ type: 'load-state', loadState: 'blocked' })
        reportBlock(
          error instanceof DOMException && error.name === 'AbortError'
            ? 'timeout'
            : 'network-error',
        )
      } finally {
        window.clearTimeout(timeout)
      }
    },
    [
      focusAfterRetryRequested,
      frameUrl,
      hashSync,
      recoveryDestinationRef,
      reportBlock,
      session,
      shareableId,
      versionId,
    ],
  )

  const markFrameReadyFromMessage = useEffectEvent(() => {
    if (reportTimerRef.current !== null) {
      window.clearTimeout(reportTimerRef.current)
      reportTimerRef.current = null
    }
    const generation = session.navigationId.current + 1
    session.navigationId.current = generation
    session.automaticRecoveryAttempts.current = 0
    dispatchFrame({ type: 'load-state', loadState: 'ready' })
    focusFrameAfterRetry()
    noteFrameAnswered(true)
    offerInitialFocus()
  })
  const handleTextSelectionMessage = useEffectEvent(
    (message: TextSelectionMessage) => {
      if (
        message.selectorFormat &&
        (message.token !== session.token.current ||
          message.versionId !== versionId)
      )
        return
      if (
        locationScoped &&
        (!message.selectorFormat ||
          !commentLocation ||
          message.targetPath !== commentLocation)
      )
        return
      const frameRect = frameRef.current?.getBoundingClientRect()
      onTextSelection({
        ...(locationScoped ? { targetPath: commentLocation } : {}),
        selectorFormat: message.selectorFormat,
        textHash: message.textHash,
        locus: parseTextLocus(message.locus),
        ambiguousAtCreation: message.ambiguousAtCreation,
        versionId: message.versionId,
        quotedText: message.quotedText,
        prefixText: message.prefixText,
        suffixText: message.suffixText,
        textStart: message.textStart,
        textEnd: message.textEnd,
        cssPath: message.cssPath,
        rect: frameRect
          ? addFrameOffset(message.rect, frameRect)
          : message.rect,
      })
    },
  )
  const handleThreadSelectedMessage = useEffectEvent(
    (threadId: string, rect: TextSelectionMessage['rect']) => {
      const frameRect = frameRef.current?.getBoundingClientRect()
      session.supersedePendingDestination()
      session.pendingJump.current = null
      onThreadSelect(
        threadId,
        frameRect ? addFrameOffset(rect, frameRect) : rect,
      )
    },
  )
  const handleOutsidePointerDownMessage = useEffectEvent(() => {
    onOutsidePointerDown()
  })
  const handleTextSelectionClearedMessage = useEffectEvent(() => {
    onTextSelectionClear()
  })
  const navigateFrame = useCallback(
    (
      destination: string,
      isCurrent: () => boolean = () => true,
      jump: PendingJump | null = null,
    ) => {
      session.pendingJump.current = null
      onFramePathChange?.(
        normalizeStaticSiteFramePath(new URL(destination).pathname),
      )
      session.navigationId.current += 1
      const destinationId = (session.destination.current += 1)
      session.automaticRecoveryAttempts.current = 0
      const needsRefresh =
        Date.now() - session.staticSiteAuthAt.current >
        STATIC_SITE_AUTH_LIFETIME_MS
      if (!needsRefresh) {
        session.token.current = null
        hashSync.flush()
        session.challenge.current = createSandboxChallenge()
        session.pendingJump.current = jump
        dispatchFrame({ type: 'navigate', url: destination })
        // The same src would not navigate a document that moved away from it
        // through history; load it again.
        if (destination === frameUrl) restartFrameInstance()
        return
      }
      void refreshSandboxFrameUrl(shareableId, versionId, destination, {
        navigation: true,
      }).then((nextFrameUrl) => {
        if (destinationId !== session.destination.current || !isCurrent())
          return
        if (!nextFrameUrl) {
          toast(linkToastMessages.recoveryFailed)
          return
        }
        session.token.current = null
        hashSync.flush()
        session.challenge.current = createSandboxChallenge()
        session.staticSiteAuthAt.current = Date.now()
        session.pendingJump.current = jump
        dispatchFrame({ type: 'navigate', url: nextFrameUrl })
      })
    },
    [
      frameUrl,
      hashSync,
      linkToastMessages,
      onFramePathChange,
      session,
      shareableId,
      versionId,
    ],
  )
  const handleLinkClickedMessage = useEffectEvent(
    (message: LinkClickedMessage) => {
      const action = classifyViewerLinkNavigation({
        href: message.href,
        appOrigin: window.location.origin,
        appHosts: [APEX_HOST, WWW_HOST],
        sandboxOrigin: trustedMessageOrigin,
        bundlePaths,
        fallbackToIndex,
        mode: linkNavigationMode,
      })
      if (action.kind === 'allow-frame') {
        navigateFrame(action.url)
      } else if (action.kind === 'open-app') {
        window.open(action.url, '_blank', 'noopener,noreferrer')
      } else if (action.kind === 'open-external') {
        if (action.disposition === 'os-handler') {
          if (
            !canUseOsHandler(
              session.token.current,
              message.token,
              hasBrowserUserActivation(window.navigator.userActivation),
            )
          ) {
            toast(linkToastMessages.blocked)
            return
          }
        }
        if (externalNavigationDecision(action, lowTrust) === 'interstitial') {
          setPendingExternalNavigation(action)
          return
        }
        if (action.disposition === 'os-handler') {
          window.location.href = action.url
          return
        }
        window.open(action.url, '_blank', 'noopener,noreferrer')
      } else if (action.kind === 'unavailable-in-document') {
        toast(linkToastMessages.unavailableInDocument)
      } else {
        toast(linkToastMessages.blocked)
      }
    },
  )

  const greetFrame = useCallback(() => {
    frameRef.current?.contentWindow?.postMessage(SANDBOX_HELLO_MESSAGE, '*')
  }, [])

  const acknowledgeFrame = useCallback(() => {
    const challenge = ensureSandboxChallenge(session.challenge.current)
    session.challenge.current = challenge
    if (session.acknowledgedChallenge.current === challenge) return
    session.acknowledgedChallenge.current = challenge
    frameRef.current?.contentWindow?.postMessage(
      {
        ...SANDBOX_READY_CHECK_MESSAGE,
        challenge,
        versionId,
        targetPath: commentLocation,
        locationScoped,
        fallbackToIndex,
        textAnchorsEnabled,
        commentLabels,
      },
      trustedMessageOrigin,
    )
  }, [
    commentLabels,
    session,
    textAnchorsEnabled,
    trustedMessageOrigin,
    versionId,
    commentLocation,
    locationScoped,
    fallbackToIndex,
  ])

  const sendHighlights = useCallback(() => {
    frameRef.current?.contentWindow?.postMessage(
      {
        source: PARENT_MESSAGE_SOURCE,
        kind: 'comment-highlights',
        versionId,
        targetPath: commentLocation,
        locationScoped,
        fallbackToIndex,
        textAnchorsEnabled,
        commentLabels,
        highlights,
      },
      trustedMessageOrigin,
    )
  }, [
    commentLabels,
    highlights,
    textAnchorsEnabled,
    trustedMessageOrigin,
    versionId,
    commentLocation,
    locationScoped,
    fallbackToIndex,
  ])
  useEffect(() => {
    if (loadState !== 'ready') return
    sendHighlights()
  }, [loadState, sendHighlights])

  const { send: sendViewerPreferences } = useSandboxViewerPreferences({
    frameRef,
    enabled: renderType === 'pdf' || renderType === 'video',
    loadState,
    trustedMessageOrigin,
    locale,
  })

  const {
    reset: resetPdfPage,
    startPageSync: startPdfPageSync,
    acceptPageChanged: acceptPdfPageChanged,
  } = useSandboxPdfPage({
    frameRef,
    renderType,
    versionId,
    loadState,
    trustedMessageOrigin,
  })

  useSandboxCommentJump({
    session,
    frameRef,
    loadState,
    locationScoped,
    commentThreads,
    commentLocation,
    targetThreadId,
    targetRequest,
    fallbackToIndex,
    trustedMessageOrigin,
    servedLocation,
    navigateFrame,
    markJumpUnavailable,
  })

  const resumeFromLiveness = useCallback(() => {
    session.navigationId.current += 1
    session.automaticRecoveryAttempts.current = 0
    dispatchFrame({ type: 'load-state', loadState: 'loading' })
    restartProbeCycle()
  }, [session])
  useSandboxLiveness({
    session,
    loadState,
    probeCycle,
    greetFrame,
    probe,
    onResume: resumeFromLiveness,
  })

  const handleFrameLoad = useCallback(() => {
    noteFrameAnswered(false)
    session.challenge.current = createSandboxChallenge()
    session.token.current = null
    resetPdfPage()
    hashSync.flush()
    setPendingExternalNavigation(null)
    mermaidRenderChallengeRef.current = null
    acknowledgeFrame()
    sendHighlights()
  }, [
    acknowledgeFrame,
    hashSync,
    noteFrameAnswered,
    resetPdfPage,
    sendHighlights,
    session,
  ])

  const handleFrameMessage = useEffectEvent((event: MessageEvent) => {
    const message = sandboxMessageFromFrame(
      event,
      trustedMessageOrigin,
      frameRef.current?.contentWindow,
    )
    if (!message) return
    if (message.kind === 'pdf-page-changed') {
      acceptPdfPageChanged(message)
    } else if (message.kind === 'media-permission-request') {
      if (mediaPermissions === 'off')
        setMedia({ key: mediaKey, permissions: 'requested' })
    } else if (message.kind === 'csp-violation') {
      const entry = { ...message, id: crypto.randomUUID() }
      dispatchFrame({
        type: 'violations',
        retain: (current) =>
          retainCspViolation(current, entry, trustedMessageOrigin, renderType),
      })
    } else if (message.kind === 'ready') {
      if (
        !message.challenge ||
        message.challenge !== session.challenge.current
      ) {
        acknowledgeFrame()
        return
      }
      session.token.current = acceptSandboxToken(
        session.token.current,
        session.challenge.current,
        message.challenge,
        message.token,
      )
      frameRef.current?.contentWindow?.postMessage(
        sandboxExternalLinkPolicyMessage(lowTrust ? 'parent' : 'direct'),
        trustedMessageOrigin,
      )
      sendViewerPreferences()
      startPdfPageSync()
      markFrameReadyFromMessage()
    } else if (message.kind === 'hash-changed') {
      if (!session.token.current || message.token !== session.token.current)
        return
      if (locationScoped) {
        const location = servedLocation(
          commentLocationFromUrl(message.path, message.hash, fallbackToIndex),
        )
        setReportedLocation((current) =>
          current?.frameUrl === frameUrl &&
          current.frameInstance === frameInstance &&
          current.location === location
            ? current
            : { frameUrl, frameInstance, location },
        )
        const jump = session.pendingJump.current
        if (jump && jump.location !== location) {
          session.pendingJump.current = null
          markJumpUnavailable(jump.threadId)
        }
        if (parentLocationRef.current !== location) {
          if (parentLocationRef.current !== undefined)
            session.supersedePendingDestination()
          parentLocationRef.current = location
          onCommentLocationChange?.(location)
        }
      }
      if (
        renderType === 'static_site' &&
        normalizeStaticSiteFramePath(message.path) !==
          normalizeStaticSiteFramePath(entrypointPath ?? '/index.html')
      )
        return
      hashSync.accept(message.hash)
    } else if (message.kind === 'anchor-resolutions') {
      acceptAnchorResolutions(message)
    } else if (message.kind === 'text-selection') {
      handleTextSelectionMessage(message)
    } else if (message.kind === 'text-selection-cleared') {
      handleTextSelectionClearedMessage()
    } else if (message.kind === 'comment-thread-selected') {
      handleThreadSelectedMessage(message.threadId, message.rect)
    } else if (message.kind === 'comment-outside-pointer-down') {
      handleOutsidePointerDownMessage()
    } else if (message.kind === 'link-clicked') {
      handleLinkClickedMessage(message)
    } else if (message.kind === 'mermaid-render-request') {
      if (
        !mermaidEnabled ||
        message.renderToken !== session.challenge.current ||
        mermaidRenderChallengeRef.current === message.renderToken
      ) {
        return
      }
      mermaidRenderChallengeRef.current = message.renderToken
      const sourceWindow = event.source
      void renderMermaidRequest(message).then((results) => {
        const frameWindow = frameRef.current?.contentWindow
        if (
          !frameWindow ||
          results.length === 0 ||
          sourceWindow !== frameWindow
        ) {
          return
        }
        frameWindow.postMessage(
          {
            source: PARENT_MESSAGE_SOURCE,
            kind: 'mermaid-rendered',
            renderToken: message.renderToken,
            results,
          },
          trustedMessageOrigin,
        )
      })
    }
  })
  useLayoutEffect(() => {
    const onMessage = (event: MessageEvent) => handleFrameMessage(event)
    window.addEventListener('message', onMessage)
    return () => window.removeEventListener('message', onMessage)
  }, [])

  const reloadFrame = () => {
    requestFocusAfterRetry()
    const generation = session.navigationId.current + 1
    session.navigationId.current = generation
    session.destination.current += 1
    session.automaticRecoveryAttempts.current = 0
    dispatchFrame({ type: 'load-state', loadState: 'resuming' })
    void refreshSandboxFrameUrl(shareableId, versionId, frameUrl, {
      getHash: hashSync.latest,
      getTargetUrl: () => recoveryDestinationRef.current,
    }).then(
      (nextFrameUrl) => {
        if (generation !== session.navigationId.current) return
        if (!nextFrameUrl) {
          dispatchFrame({ type: 'paused', retryFailed: true })
          return
        }
        session.token.current = null
        session.challenge.current = createSandboxChallenge()
        dispatchFrame({ type: 'reload', url: nextFrameUrl })
        restartFrameInstance()
      },
      () => {
        if (generation !== session.navigationId.current) return
        dispatchFrame({ type: 'paused', retryFailed: true })
      },
    )
  }

  return {
    violations,
    loadState,
    retryFailed: frameState.retryFailed,
    frameUrl,
    frameSourceChanged: frameState.changed,
    frameInstance,
    isTransitioning,
    frameRef,
    primaryActionRef,
    handleFrameLoad,
    retry: reloadFrame,
    mediaPermissions,
    enableMediaPermissions: () => {
      setMedia({ key: mediaKey, permissions: 'enabled' })
      reloadFrame()
    },
    dismissMediaPermissions: () =>
      setMedia({ key: mediaKey, permissions: 'dismissed' }),
    pendingExternalNavigation,
    cancelExternalNavigation: () => setPendingExternalNavigation(null),
    continueExternalNavigation: () => {
      if (!pendingExternalNavigation) return
      continueExternalNavigation(pendingExternalNavigation, window)
      setPendingExternalNavigation(null)
    },
  }
}
