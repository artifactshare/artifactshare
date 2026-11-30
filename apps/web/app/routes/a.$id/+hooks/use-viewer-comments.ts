import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useReducer,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { useLatestRef } from '~/hooks/use-latest-ref'
import { type CommentThreadView } from '~/lib/comments'
import {
  type AnchorResolutionMessage,
  type TextSelectionMessage,
} from '~/lib/csp-reporter'
import { type NewCommentMessage } from '~/lib/viewer-revisit'
import { type CommentThreadPatch } from '../+components/comment-history'
import { type AppliedCommentMutationEchoes } from '../+components/comment-mutation-echo'
import { firstNewCommentThread } from '../+components/comment-order'
import {
  createCommentSession,
  type CommentSession,
} from '../+components/comment-session'
import { getActiveElement } from '../+components/viewer-dom'
import { type PendingTextAnchor } from '../+components/viewer-comment-types'
import {
  emptyPresence,
  useLiveCommentConnection,
  type CommentDisplay,
  type ViewerPresence,
} from './use-live-comment-connection'
import { assertNever } from '~/lib/assert-never'

export interface ViewerCommentState {
  artifactId: string
  currentVersionId: string | null
  threads: ReadonlyArray<CommentThreadView>
  presence: ReadonlyArray<ViewerPresence>
  panelOpen: boolean
  panelHasOpened: boolean
  focusTargetOnOpen: boolean
  targetThreadId: string | null
  targetThreadScroll: 'center' | 'start'
  targetThreadRequest: number
  pendingTextAnchor: PendingTextAnchor | null
  pendingComposerOpen: boolean
  inlineThreadId: string | null
  inlineThreadRect: TextSelectionMessage['rect'] | null
}

type ViewerCommentAction =
  | { type: 'data-status-changed' }
  | {
      type: 'artifact-changed'
      artifactId: string
      currentVersionId: string | null
      threads: ReadonlyArray<CommentThreadView>
    }
  | {
      type: 'threads-replaced'
      threads: ReadonlyArray<CommentThreadView>
      deletedThreadId?: string
    }
  | {
      type: 'presence-replaced'
      presence: ReadonlyArray<ViewerPresence>
    }
  | { type: 'target-focus-consumed' }
  | { type: 'version-changed'; currentVersionId: string | null }
  | {
      type: 'panel-open-changed'
      open: boolean
      revisitThreadId?: string | null
    }
  | {
      type: 'thread-targeted'
      threadId: string
      scroll?: ViewerCommentState['targetThreadScroll']
    }
  | { type: 'text-selection-started'; anchor: PendingTextAnchor }
  | { type: 'pending-composer-opened' }
  | {
      type: 'inline-thread-opened'
      threadId: string
      rect: TextSelectionMessage['rect']
    }
  | { type: 'inline-popover-closed' }
  | { type: 'pending-text-anchor-cleared' }
  | { type: 'comment-location-changed' }

export function createViewerCommentState(
  artifactId: string,
  currentVersionId: string | null,
  threads: ReadonlyArray<CommentThreadView>,
  targetThreadId: string | null,
): ViewerCommentState {
  return {
    artifactId,
    currentVersionId,
    threads,
    presence: emptyPresence,
    panelOpen: false,
    panelHasOpened: false,
    focusTargetOnOpen: false,
    targetThreadId,
    targetThreadScroll: 'start',
    targetThreadRequest: 0,
    pendingTextAnchor: null,
    pendingComposerOpen: false,
    inlineThreadId: null,
    inlineThreadRect: null,
  }
}

export function viewerCommentReducer(
  state: ViewerCommentState,
  action: ViewerCommentAction,
): ViewerCommentState {
  switch (action.type) {
    case 'data-status-changed':
      return { ...state }
    case 'artifact-changed':
      return createViewerCommentState(
        action.artifactId,
        action.currentVersionId,
        action.threads,
        null,
      )
    case 'threads-replaced': {
      const hasTargetThread =
        state.targetThreadId !== action.deletedThreadId &&
        (action.threads.some((thread) => thread.id === state.targetThreadId) ||
          !state.threads.some((thread) => thread.id === state.targetThreadId))
      const hasInlineThread = action.threads.some(
        (thread) => thread.id === state.inlineThreadId,
      )
      return {
        ...state,
        threads: action.threads,
        targetThreadId: hasTargetThread ? state.targetThreadId : null,
        focusTargetOnOpen: hasTargetThread && state.focusTargetOnOpen,
        targetThreadScroll: hasTargetThread
          ? state.targetThreadScroll
          : 'start',
        inlineThreadId: hasInlineThread ? state.inlineThreadId : null,
        inlineThreadRect: hasInlineThread ? state.inlineThreadRect : null,
      }
    }
    case 'target-focus-consumed':
      return { ...state, focusTargetOnOpen: false }
    case 'presence-replaced':
      return { ...state, presence: action.presence }
    case 'version-changed':
      return {
        ...state,
        currentVersionId: action.currentVersionId,
        focusTargetOnOpen: false,
        targetThreadId: null,
        targetThreadScroll: 'start',
        pendingTextAnchor: null,
        pendingComposerOpen: false,
        inlineThreadId: null,
        inlineThreadRect: null,
      }
    case 'panel-open-changed':
      return action.open
        ? {
            ...state,
            panelOpen: true,
            panelHasOpened: true,
            targetThreadId: action.revisitThreadId ?? state.targetThreadId,
            targetThreadScroll:
              action.revisitThreadId == null
                ? state.targetThreadScroll
                : 'start',
            focusTargetOnOpen: Boolean(action.revisitThreadId),
            pendingTextAnchor: null,
            pendingComposerOpen: false,
            inlineThreadId: null,
            inlineThreadRect: null,
          }
        : {
            ...state,
            panelOpen: false,
            focusTargetOnOpen: false,
            targetThreadId: null,
            targetThreadScroll: 'start',
            pendingTextAnchor: null,
            pendingComposerOpen: false,
            inlineThreadId: null,
            inlineThreadRect: null,
          }
    case 'thread-targeted':
      return {
        ...state,
        panelOpen: true,
        panelHasOpened: true,
        targetThreadId: action.threadId,
        targetThreadRequest: state.targetThreadRequest + 1,
        focusTargetOnOpen: false,
        targetThreadScroll: action.scroll ?? 'start',
        inlineThreadId: null,
        inlineThreadRect: null,
      }
    case 'text-selection-started':
      return {
        ...state,
        panelOpen: false,
        focusTargetOnOpen: false,
        targetThreadId: null,
        targetThreadScroll: 'start',
        pendingTextAnchor: action.anchor,
        pendingComposerOpen: false,
        inlineThreadId: null,
        inlineThreadRect: null,
      }
    case 'pending-composer-opened':
      return state.pendingTextAnchor
        ? { ...state, pendingComposerOpen: true }
        : state
    case 'inline-thread-opened':
      return {
        ...state,
        pendingTextAnchor: null,
        pendingComposerOpen: false,
        inlineThreadId: action.threadId,
        inlineThreadRect: action.rect,
      }
    case 'inline-popover-closed':
      return {
        ...state,
        focusTargetOnOpen: false,
        targetThreadId: null,
        targetThreadScroll: 'start',
        inlineThreadId: null,
        inlineThreadRect: null,
      }
    case 'pending-text-anchor-cleared':
      return { ...state, pendingTextAnchor: null, pendingComposerOpen: false }
    case 'comment-location-changed':
      return {
        ...state,
        pendingTextAnchor: null,
        pendingComposerOpen: false,
        inlineThreadId: null,
        inlineThreadRect: null,
      }
    default: {
      return assertNever(action)
    }
  }
}

export type ViewerCommentsInput = {
  commentLocation?: string | null
  framePresent: boolean
  artifactId: string
  currentUserId: string | null
  currentVersionId: string | null
  initialThreads: ReadonlyArray<CommentThreadView>
  entryNewCommentMessages?: ReadonlyArray<NewCommentMessage>
  targetCommentId: string | null
  liveEnabled: boolean
  onViewCountChanged?: (viewCount: number) => void
  onVersionChanged?: (currentVersionId: string) => void
  onVersionReconcile?: () => void
  onLiveConnectionChanged?: (connected: boolean) => void
  onPanelOpened?: () => void
}

export type ViewerComments = {
  state: ViewerCommentState
  presence: ReadonlyArray<ViewerPresence>
  totalCount: number
  returnFocusRef: RefObject<HTMLElement | null>
  requestedFilter: 'all' | undefined
  focusTargetOnOpen: boolean
  pageSession: CommentSession
  targetFetchFailed: boolean
  retryTargetFetch: () => void
  consumeTargetFocus: () => void
  isCurrentArtifactId: (requestArtifactId: string) => boolean
  openPanel: (
    returnFocusTo?: HTMLElement | null,
    requestedFilter?: 'all',
    newCommentMessages?: ReadonlyArray<NewCommentMessage>,
  ) => void
  replaceThreads: (
    rows: ReadonlyArray<CommentThreadView>,
    patch?: CommentThreadPatch,
  ) => void
  applyAnchorResolutions: (results: AnchorResolutionMessage['results']) => void
  panelThreads: ReadonlyArray<CommentThreadView>
  setAnchorCheckingAvailable: (available: boolean) => void
  changePanelOpen: (open: boolean) => void
  targetThread: (
    threadId: string,
    options?: { scroll?: ViewerCommentState['targetThreadScroll'] },
  ) => void
  startTextSelection: (anchor: PendingTextAnchor) => void
  openPendingComposer: () => void
  openInlineThread: (
    threadId: string,
    rect: TextSelectionMessage['rect'],
  ) => void
  closeInlinePopover: () => void
  clearPendingTextAnchor: () => void
  clearLocationComments: () => void
}

export function useViewerComments({
  framePresent,
  artifactId,
  currentUserId,
  currentVersionId,
  initialThreads,
  entryNewCommentMessages,
  targetCommentId,
  liveEnabled,
  onViewCountChanged,
  onVersionChanged,
  onVersionReconcile,
  onLiveConnectionChanged,
  onPanelOpened,
  commentLocation,
}: ViewerCommentsInput): ViewerComments {
  const committedSession = useRef<CommentSession | null>(null)
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const requestedFilterRef = useRef<'all' | undefined>(undefined)
  const artifactIdRef = useLatestRef(artifactId)
  const currentUserIdRef = useLatestRef(currentUserId)
  const onPanelOpenedRef = useLatestRef(onPanelOpened)
  const [appliedCommentMutationEchoes] = useState<AppliedCommentMutationEchoes>(
    () => new Map(),
  )
  const [state, dispatchComment] = useReducer(viewerCommentReducer, null, () =>
    createViewerCommentState(
      artifactId,
      currentVersionId,
      initialThreads,
      targetCommentId,
    ),
  )
  const totalCount = state.threads.length
  const selectedThreadIdRef = useLatestRef(state.targetThreadId)

  if (state.artifactId !== artifactId) {
    dispatchComment({
      type: 'artifact-changed',
      artifactId,
      currentVersionId,
      threads: initialThreads,
    })
  }

  if (
    state.artifactId === artifactId &&
    state.currentVersionId !== currentVersionId
  ) {
    dispatchComment({ type: 'version-changed', currentVersionId })
  }

  useEffect(() => {
    if (!targetCommentId) return
    returnFocusRef.current = null
    onPanelOpenedRef.current?.()
    dispatchComment({ type: 'thread-targeted', threadId: targetCommentId })
  }, [onPanelOpenedRef, targetCommentId])

  const isCurrentArtifactId = useCallback(
    (requestArtifactId: string) => artifactIdRef.current === requestArtifactId,
    [artifactIdRef],
  )

  const consumeTargetFocus = useCallback(() => {
    dispatchComment({ type: 'target-focus-consumed' })
  }, [])

  const changePanelOpen = useCallback(
    (open: boolean) => {
      if (!open) {
        requestedFilterRef.current = undefined
      }
      if (open) onPanelOpenedRef.current?.()
      dispatchComment({ type: 'panel-open-changed', open })
    },
    [onPanelOpenedRef],
  )

  const targetThread = useCallback(
    (
      threadId: string,
      options?: { scroll?: ViewerCommentState['targetThreadScroll'] },
    ) => {
      onPanelOpenedRef.current?.()
      dispatchComment({
        type: 'thread-targeted',
        threadId,
        scroll: options?.scroll,
      })
    },
    [onPanelOpenedRef],
  )

  const startTextSelection = useCallback((anchor: PendingTextAnchor) => {
    returnFocusRef.current = null
    dispatchComment({ type: 'text-selection-started', anchor })
  }, [])

  const openPendingComposer = useCallback(() => {
    dispatchComment({ type: 'pending-composer-opened' })
  }, [])

  const openInlineThread = useCallback(
    (threadId: string, rect: TextSelectionMessage['rect']) => {
      dispatchComment({ type: 'inline-thread-opened', threadId, rect })
    },
    [],
  )

  const closeInlinePopover = useCallback(() => {
    dispatchComment({ type: 'inline-popover-closed' })
  }, [])

  const clearPendingTextAnchor = useCallback(() => {
    dispatchComment({ type: 'pending-text-anchor-cleared' })
  }, [])

  const clearLocationComments = useCallback(() => {
    dispatchComment({ type: 'comment-location-changed' })
  }, [])

  const [reportedAnchorCheckingAvailable, setAnchorCheckingAvailable] =
    useState(true)
  const anchorCheckingAvailable =
    framePresent && reportedAnchorCheckingAvailable
  const panelThreads = useMemo(
    () =>
      state.threads.map((thread) =>
        (!anchorCheckingAvailable ||
          (commentLocation !== undefined &&
            thread.subject.kind === 'text' &&
            thread.subject.targetPath !== commentLocation)) &&
        thread.subject.kind === 'text' &&
        (thread.subject.checking ||
          thread.subject.positionState === 'unchecked')
          ? { ...thread, subject: { ...thread.subject, checking: false } }
          : thread,
      ),
    [state.threads, anchorCheckingAvailable, commentLocation],
  )

  const openPanel = useCallback(
    (
      returnFocusTo?: HTMLElement | null,
      requestedFilter?: 'all',
      newCommentMessages?: ReadonlyArray<NewCommentMessage>,
    ) => {
      returnFocusRef.current = returnFocusTo ?? getActiveElement()
      const pairs =
        newCommentMessages ??
        (!state.panelHasOpened && !state.targetThreadId
          ? entryNewCommentMessages
          : undefined)
      const threadId =
        pairs === undefined
          ? undefined
          : firstNewCommentThread(panelThreads, pairs)
      requestedFilterRef.current = threadId ? 'all' : requestedFilter
      onPanelOpenedRef.current?.()
      dispatchComment({
        type: 'panel-open-changed',
        open: true,
        revisitThreadId: threadId,
      })
    },
    [
      onPanelOpenedRef,
      panelThreads,
      entryNewCommentMessages,
      state.panelHasOpened,
      state.targetThreadId,
    ],
  )

  const createDisplay = (): CommentDisplay => {
    let settlementListener: (() => void) | null = null
    let attached = false
    let pendingSettlement = false
    const notifySettlement = () => {
      if (!attached) return
      if (settlementListener) settlementListener()
      else pendingSettlement = true
    }
    let pageAuthListener: (() => void) | null = null
    const contacts = {
      subscribeSettlement(listener: () => void) {
        settlementListener = listener
        if (attached && pendingSettlement) {
          pendingSettlement = false
          listener()
        }
        return () => {
          if (settlementListener === listener) settlementListener = null
        }
      },
      onPageAuthError(listener: () => void) {
        pageAuthListener = listener
        return () => {
          if (pageAuthListener === listener) pageAuthListener = null
        }
      },
    }
    const session = createCommentSession({
      artifactId,
      initialThreads,
      currentUserId,
      getSelectedThreadId: () => selectedThreadIdRef.current,
      getCurrentUserId: () => currentUserIdRef.current,
      appliedEchoes: appliedCommentMutationEchoes,
      onMutationSettled: notifySettlement,
      onPageAuthError: () => pageAuthListener?.(),
    })
    return {
      ...contacts,
      session,
      attach() {
        attached = true
        const detach = session.attach()
        return () => {
          attached = false
          pendingSettlement = false
          detach()
        }
      },
    }
  }
  const [owner, setOwner] = useState(() => ({
    artifactId,
    display: createDisplay(),
  }))
  if (owner.artifactId !== artifactId)
    setOwner({ artifactId, display: createDisplay() })
  const display = owner.display
  const session = display.session
  useLayoutEffect(() => {
    committedSession.current = session
    const unsubscribe = session.subscribe((replaced) => {
      if (!replaced) {
        dispatchComment({ type: 'data-status-changed' })
        return
      }
      const snapshot = session.getSnapshot()
      dispatchComment({
        type: 'threads-replaced',
        threads: snapshot.threads,
        deletedThreadId: snapshot.deletedThreadId,
      })
    })
    const detach = display.attach()
    return () => {
      if (committedSession.current === session) committedSession.current = null
      unsubscribe()
      detach()
    }
  }, [display, session])
  const replaceThreads = useCallback(
    (rows: ReadonlyArray<CommentThreadView>, patch?: CommentThreadPatch) => {
      committedSession.current?.applyMutation(rows, patch)
    },
    [],
  )
  const applyAnchorResolutions = useCallback(
    (results: AnchorResolutionMessage['results']) => {
      committedSession.current?.applyAnchorResults(results)
    },
    [],
  )
  const retryTargetFetch = useCallback(() => {
    committedSession.current?.retryTarget()
  }, [])
  const acceptedTargetId = state.targetThreadId
  useEffect(() => {
    session.ensureTarget()
  }, [session, acceptedTargetId])

  useLiveCommentConnection({
    artifactId,
    currentUserId,
    liveEnabled,
    display,
    session,
    committedSessionRef: committedSession,
    isCurrentArtifactId,
    onPresenceReplaced: (presence) => {
      dispatchComment({ type: 'presence-replaced', presence })
    },
    onViewCountChanged,
    onVersionChanged,
    onVersionReconcile,
    onLiveConnectionChanged,
  })

  return {
    state,
    presence: liveEnabled ? state.presence : emptyPresence,
    totalCount,
    returnFocusRef,
    requestedFilter: requestedFilterRef.current,
    focusTargetOnOpen: state.focusTargetOnOpen,
    pageSession: session,
    targetFetchFailed: session.getSnapshot().failedThreadIds.length > 0,
    retryTargetFetch,
    consumeTargetFocus,
    isCurrentArtifactId,
    openPanel,
    replaceThreads,
    applyAnchorResolutions,
    panelThreads,
    setAnchorCheckingAvailable,
    changePanelOpen,
    targetThread,
    startTextSelection,
    openPendingComposer,
    openInlineThread,
    closeInlinePopover,
    clearPendingTextAnchor,
    clearLocationComments,
  }
}
