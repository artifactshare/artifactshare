import { useEffect, useEffectEvent } from 'react'
import { type CommentThreadView } from '~/lib/comments'
import {
  fetchJsonWithViewerTimeout,
  logViewerNetworkEvent,
  startCommentNetworkOperation,
  VIEWER_FETCH_TIMEOUT_MS,
} from '~/lib/viewer-network'
import { acquireCommentRuntime } from '../+components/comment-runtime-browser'
import { isCommentAuthErrorStatus } from '../+components/comment-refresh'
import {
  type CommentRecoveryTicket,
  type CommentSession,
} from '../+components/comment-session'

export interface ViewerPresence {
  id: string
  name: string
  image: string | null
  initial: string
}

export type CommentDisplay = {
  session: CommentSession
  subscribeSettlement: (listener: () => void) => () => void
  onPageAuthError: (listener: () => void) => () => void
  attach: () => () => void
}

export const emptyPresence: ReadonlyArray<ViewerPresence> = []

const LIVE_PING_INTERVAL_MS = 30_000
const LIVE_PONG_TIMEOUT_MS = 10_000

export type LiveCommentConnectionInput = {
  artifactId: string
  currentUserId: string | null
  liveEnabled: boolean
  display: CommentDisplay
  session: CommentSession
  committedSessionRef: { current: CommentSession | null }
  isCurrentArtifactId: (artifactId: string) => boolean
  onPresenceReplaced: (presence: ReadonlyArray<ViewerPresence>) => void
  onViewCountChanged?: (viewCount: number) => void
  onVersionChanged?: (currentVersionId: string) => void
  onVersionReconcile?: () => void
  onLiveConnectionChanged?: (connected: boolean) => void
}

async function fetchCommentThreads<T>(
  artifactId: string,
  signal: AbortSignal,
  options: Parameters<typeof fetchJsonWithViewerTimeout>[2] = {},
) {
  const lease = acquireCommentRuntime(artifactId)
  try {
    return await fetchJsonWithViewerTimeout<T>(
      `/api/shareables/${encodeURIComponent(artifactId)}/comments`,
      { headers: { accept: 'application/json' }, signal },
      options,
    )
  } finally {
    lease.release()
  }
}

type LiveRecoveryCheckResult =
  | { outcome: 'authorized'; threads: ReadonlyArray<CommentThreadView> }
  | { outcome: 'denied' | 'indeterminate' }

export function classifyLiveRecoveryResponse(
  response: Response,
  body: unknown,
): LiveRecoveryCheckResult {
  if (isCommentAuthErrorStatus(response.status)) return { outcome: 'denied' }
  if (
    !response.ok ||
    !body ||
    typeof body !== 'object' ||
    Array.isArray(body)
  ) {
    return { outcome: 'indeterminate' }
  }
  if (!Object.prototype.hasOwnProperty.call(body, 'threads')) {
    return { outcome: 'indeterminate' }
  }
  const threads = (body as { threads?: unknown }).threads
  return Array.isArray(threads)
    ? { outcome: 'authorized', threads: threads as CommentThreadView[] }
    : { outcome: 'indeterminate' }
}

type LiveMessage =
  | { type: 'presence'; users: ViewerPresence[] }
  | {
      type: 'comments-changed'
      threadId?: string
      originMutationId?: string
      originUserId?: string
    }
  | { type: 'view-count-changed'; viewCount: number }
  | { type: 'version-changed'; currentVersionId: string }
  | { type: 'pong' }

export function parseLiveMessage(data: unknown): LiveMessage | null {
  if (typeof data !== 'string') return null
  if (data === 'pong') return { type: 'pong' }
  const parsed = parseJson(data)
  if (!parsed || typeof parsed !== 'object') return null
  const message = parsed as {
    type?: unknown
    users?: unknown
    viewCount?: unknown
    currentVersionId?: unknown
    threadId?: unknown
    originMutationId?: unknown
    originUserId?: unknown
  }
  if (message.type === 'comments-changed') {
    const identity =
      typeof message.threadId === 'string' &&
      message.threadId.length > 0 &&
      message.threadId.length <= 128
        ? { threadId: message.threadId }
        : {}
    return typeof message.originMutationId === 'string' &&
      message.originMutationId.length > 0 &&
      typeof message.originUserId === 'string' &&
      message.originUserId.length > 0
      ? {
          type: message.type,
          ...identity,
          originMutationId: message.originMutationId,
          originUserId: message.originUserId,
        }
      : { type: message.type, ...identity }
  }
  if (message.type === 'version-changed') {
    return typeof message.currentVersionId === 'string' &&
      message.currentVersionId.length > 0
      ? { type: message.type, currentVersionId: message.currentVersionId }
      : null
  }
  if (message.type === 'view-count-changed') {
    const viewCount = parseViewCount(message.viewCount)
    if (viewCount === null) return null
    return { type: message.type, viewCount }
  }
  if (message.type !== 'presence' || !Array.isArray(message.users)) return null
  const users = message.users.flatMap((user): ViewerPresence[] => {
    if (!user || typeof user !== 'object') return []
    const raw = user as Record<string, unknown>
    if (
      typeof raw.id !== 'string' ||
      typeof raw.name !== 'string' ||
      typeof raw.initial !== 'string' ||
      (raw.image !== null && typeof raw.image !== 'string')
    ) {
      return []
    }
    return [
      {
        id: raw.id,
        name: raw.name,
        initial: raw.initial,
        image: raw.image,
      },
    ]
  })
  return { type: 'presence', users }
}

function parseViewCount(value: unknown): number | null {
  if (
    typeof value !== 'number' ||
    !Number.isFinite(value) ||
    !Number.isInteger(value) ||
    value < 0
  ) {
    return null
  }
  return value
}

function parseJson(value: string): unknown {
  try {
    return JSON.parse(value) as unknown
  } catch {
    return null
  }
}

export function useLiveCommentConnection({
  artifactId,
  currentUserId,
  liveEnabled,
  display,
  session,
  committedSessionRef,
  isCurrentArtifactId,
  onPresenceReplaced,
  onViewCountChanged,
  onVersionChanged,
  onVersionReconcile,
  onLiveConnectionChanged,
}: LiveCommentConnectionInput): void {
  const replacePresence = useEffectEvent(
    (presence: ReadonlyArray<ViewerPresence>) => {
      onPresenceReplaced(presence)
    },
  )
  const notifyViewCount = useEffectEvent((viewCount: number) => {
    onViewCountChanged?.(viewCount)
  })
  const notifyVersionChanged = useEffectEvent((currentVersionId: string) => {
    onVersionChanged?.(currentVersionId)
  })
  const notifyVersionReconcile = useEffectEvent(() => {
    onVersionReconcile?.()
  })
  const notifyLiveConnection = useEffectEvent((connected: boolean) => {
    onLiveConnectionChanged?.(connected)
  })
  useEffect(() => {
    type ConnectionKind = 'ordinary' | 'renewal' | 'bounded'
    type RecoveryCheckCompletion =
      | {
          outcome: 'authorized'
          threads: ReadonlyArray<CommentThreadView>
          capture: CommentRecoveryTicket
        }
      | { outcome: 'denied' | 'indeterminate' | 'cancelled' }
    const ORDINARY_CHECK_AFTER_MS = 60_000
    const ORDINARY_STOP_AFTER_MS = 120_000
    const EXPIRY_CODE = 4401
    const EXPIRY_REASON = 'live-authorization-expired'

    let disposed = false
    let socket: WebSocket | null = null
    let finishSocketAttempt: ReturnType<
      typeof startCommentNetworkOperation
    > | null = null
    let hasOpenedSocket = false
    let retryTimer: number | null = null
    let preOpenTimer: number | null = null
    let stableTimer: number | null = null
    let pingTimer: number | null = null
    let pongTimer: number | null = null
    let reconnectAttempt = 0
    let reconnectStopped = false
    let ordinaryStartedAt: number | null = null
    let ordinaryCheckUsed = false
    let ordinaryIndeterminate = false
    let renewalActive = false
    let renewalAttempts = 0
    let boundedAttempts = 0
    let hiddenInterrupted = false
    let recoveryController: AbortController | null = null
    let recoveryPromise: Promise<RecoveryCheckCompletion> | null = null
    let recoverySequence = 0

    const clearRetryTimer = () => {
      if (retryTimer === null) return
      window.clearTimeout(retryTimer)
      retryTimer = null
    }
    const clearPreOpenTimer = () => {
      if (preOpenTimer === null) return
      window.clearTimeout(preOpenTimer)
      preOpenTimer = null
    }
    const clearStableTimer = () => {
      if (stableTimer === null) return
      window.clearTimeout(stableTimer)
      stableTimer = null
    }
    const clearPingTimer = () => {
      if (pingTimer === null) return
      window.clearInterval(pingTimer)
      pingTimer = null
    }
    const clearPongTimer = () => {
      if (pongTimer === null) return
      window.clearTimeout(pongTimer)
      pongTimer = null
    }
    const clearHeartbeat = () => {
      clearPingTimer()
      clearPongTimer()
    }
    const clearDisplay = () => {
      notifyLiveConnection(false)
      replacePresence(emptyPresence)
    }
    const releaseSocket = (close = false) => {
      finishSocketAttempt?.(close ? 'abort' : 'network-error')
      finishSocketAttempt = null
      const current = socket
      socket = null
      clearPreOpenTimer()
      clearStableTimer()
      clearHeartbeat()
      if (close) {
        try {
          current?.close()
        } catch {
          // The released socket can no longer affect this lifecycle.
        }
      }
    }
    const cancelRecoveryCheck = () => {
      recoverySequence += 1
      recoveryController?.abort()
      recoveryController = null
      recoveryPromise = null
    }
    const stopRecovery = () => {
      reconnectStopped = true
      clearRetryTimer()
      releaseSocket(true)
      cancelRecoveryCheck()
      renewalActive = false
      hiddenInterrupted = false
      clearDisplay()
    }
    const requestCommentRefresh = (ownerSocket: WebSocket | null) => {
      void session.requestRefresh().then((result) => {
        if (
          result !== 'close-connection' ||
          disposed ||
          document.visibilityState === 'hidden' ||
          ownerSocket === null ||
          socket !== ownerSocket
        ) {
          return
        }
        stopRecovery()
      })
    }

    const runRecoveryCheck = (
      absoluteDeadlineMs?: number,
    ): Promise<RecoveryCheckCompletion> => {
      if (
        disposed ||
        committedSessionRef.current !== session ||
        !isCurrentArtifactId(artifactId)
      )
        return Promise.resolve({ outcome: 'cancelled' })
      if (recoveryPromise) return recoveryPromise
      const controller = new AbortController()
      const capture = session.captureRecovery()
      const sequence = recoverySequence + 1
      recoverySequence = sequence
      recoveryController = controller
      let boundaryTimer: number | null = null
      if (absoluteDeadlineMs !== undefined) {
        boundaryTimer = window.setTimeout(
          () => controller.abort(),
          Math.max(0, absoluteDeadlineMs - Date.now()),
        )
      }
      const currentPromise = (async (): Promise<RecoveryCheckCompletion> => {
        let completion: LiveRecoveryCheckResult
        try {
          const result = await fetchCommentThreads<unknown>(
            artifactId,
            controller.signal,
            {
              requireJson: true,
              commentDiagnostic: {
                operation: 'recovery',
              },
            },
          )
          completion = classifyLiveRecoveryResponse(
            result.response,
            result.body,
          )
        } catch {
          completion = { outcome: 'indeterminate' }
        } finally {
          if (boundaryTimer !== null) window.clearTimeout(boundaryTimer)
          if (recoveryController === controller) {
            recoveryController = null
            recoveryPromise = null
          }
        }
        if (
          disposed ||
          committedSessionRef.current !== session ||
          sequence !== recoverySequence ||
          !isCurrentArtifactId(artifactId)
        ) {
          return { outcome: 'cancelled' }
        }
        if (controller.signal.aborted) return { outcome: 'indeterminate' }
        return completion.outcome === 'authorized'
          ? { ...completion, capture }
          : completion
      })()
      recoveryPromise = currentPromise
      return currentPromise
    }

    const sendPing = (currentSocket: WebSocket) => {
      if (
        socket !== currentSocket ||
        currentSocket.readyState !== WebSocket.OPEN
      ) {
        return
      }
      clearPongTimer()
      try {
        currentSocket.send('ping')
      } catch {
        logViewerNetworkEvent({
          channel: 'websocket',
          state: 'ping-send-failed',
          shareableId: artifactId,
        })
        currentSocket.close()
        return
      }
      pongTimer = window.setTimeout(() => {
        if (socket !== currentSocket) return
        logViewerNetworkEvent({
          channel: 'websocket',
          state: 'heartbeat-timeout',
          shareableId: artifactId,
        })
        currentSocket.close()
      }, LIVE_PONG_TIMEOUT_MS)
    }

    let startSocket: (kind: ConnectionKind) => void

    const scheduleBoundedAttempt = (
      kind: 'renewal' | 'bounded',
      delay: number,
    ) => {
      delay += Math.random() * Math.min(250, delay / 4)
      const attempt =
        kind === 'renewal' ? renewalAttempts + 1 : boundedAttempts + 1
      logViewerNetworkEvent({
        channel: 'websocket',
        state: 'reconnect-scheduled',
        shareableId: artifactId,
        attempt,
        delay,
      })
      clearRetryTimer()
      retryTimer = window.setTimeout(() => {
        retryTimer = null
        if (
          disposed ||
          document.visibilityState === 'hidden' ||
          reconnectStopped ||
          socket
        ) {
          return
        }
        startSocket(kind)
      }, delay)
    }

    const finishRenewalFailure = async () => {
      if (renewalAttempts === 1) {
        const result = await runRecoveryCheck()
        if (result.outcome === 'cancelled') return
        if (
          disposed ||
          !renewalActive ||
          document.visibilityState === 'hidden'
        ) {
          return
        }
        if (result.outcome !== 'authorized') {
          stopRecovery()
          return
        }
        session.retainRecovery(result.capture, result.threads)
        scheduleBoundedAttempt('renewal', 2_000)
        return
      }
      if (renewalAttempts === 2) {
        scheduleBoundedAttempt('renewal', 4_000)
        return
      }
      stopRecovery()
    }

    const ordinaryBoundary = () =>
      ordinaryStartedAt === null
        ? null
        : ordinaryStartedAt + ORDINARY_STOP_AFTER_MS

    const scheduleOrdinaryRetry = () => {
      if (
        disposed ||
        reconnectStopped ||
        document.visibilityState === 'hidden'
      ) {
        return
      }
      const boundary = ordinaryBoundary()
      if (
        ordinaryIndeterminate &&
        boundary !== null &&
        Date.now() >= boundary
      ) {
        stopRecovery()
        return
      }
      const base = Math.min(1000 * 2 ** reconnectAttempt, 30_000)
      let delay = Math.min(
        base + Math.random() * Math.min(250, base / 4),
        30_000,
      )
      reconnectAttempt += 1
      if (ordinaryIndeterminate && boundary !== null) {
        delay = Math.min(delay, Math.max(0, boundary - Date.now()))
      }
      logViewerNetworkEvent({
        channel: 'websocket',
        state: 'reconnect-scheduled',
        shareableId: artifactId,
        attempt: reconnectAttempt,
        delay,
      })
      clearRetryTimer()
      retryTimer = window.setTimeout(() => {
        retryTimer = null
        if (
          disposed ||
          reconnectStopped ||
          document.visibilityState === 'hidden' ||
          socket
        ) {
          return
        }
        const currentBoundary = ordinaryBoundary()
        if (
          ordinaryIndeterminate &&
          currentBoundary !== null &&
          Date.now() >= currentBoundary
        ) {
          stopRecovery()
          return
        }
        if (
          ordinaryStartedAt !== null &&
          Date.now() - ordinaryStartedAt >= ORDINARY_CHECK_AFTER_MS &&
          !ordinaryCheckUsed
        ) {
          ordinaryCheckUsed = true
          const checkBoundary = ordinaryStartedAt + ORDINARY_STOP_AFTER_MS
          void runRecoveryCheck(checkBoundary).then((result) => {
            if (result.outcome === 'cancelled') return
            if (
              disposed ||
              reconnectStopped ||
              document.visibilityState === 'hidden' ||
              ordinaryStartedAt === null
            ) {
              return
            }
            if (result.outcome === 'denied') {
              stopRecovery()
              return
            }
            if (result.outcome === 'authorized') {
              session.retainRecovery(result.capture, result.threads)
              boundedAttempts = 0
              startSocket('bounded')
              return
            }
            ordinaryIndeterminate = true
            scheduleOrdinaryRetry()
          })
          return
        }
        startSocket('ordinary')
      }, delay)
    }

    const handlePreOpenFailure = (kind: ConnectionKind) => {
      if (
        disposed ||
        reconnectStopped ||
        document.visibilityState === 'hidden'
      ) {
        return
      }
      if (kind === 'renewal') {
        void finishRenewalFailure()
        return
      }
      if (kind === 'bounded') {
        if (boundedAttempts === 1) {
          scheduleBoundedAttempt('bounded', 2_000)
        } else if (boundedAttempts === 2) {
          scheduleBoundedAttempt('bounded', 4_000)
        } else {
          stopRecovery()
        }
        return
      }
      ordinaryStartedAt ??= Date.now()
      scheduleOrdinaryRetry()
    }

    startSocket = (kind) => {
      if (
        disposed ||
        reconnectStopped ||
        document.visibilityState === 'hidden' ||
        socket
      ) {
        return
      }
      if (
        (kind === 'renewal' && renewalAttempts >= 3) ||
        (kind === 'bounded' && boundedAttempts >= 3)
      ) {
        stopRecovery()
        return
      }
      if (kind === 'renewal') renewalAttempts += 1
      if (kind === 'bounded') boundedAttempts += 1
      const boundary = ordinaryBoundary()
      if (
        kind === 'ordinary' &&
        ordinaryIndeterminate &&
        boundary !== null &&
        Date.now() >= boundary
      ) {
        stopRecovery()
        return
      }

      const url = new URL(
        `/api/shareables/${encodeURIComponent(artifactId)}/live`,
        window.location.href,
      )
      url.protocol = window.location.protocol === 'https:' ? 'wss:' : 'ws:'

      const finishAttempt = startCommentNetworkOperation({
        operation: 'socket',
      })
      finishSocketAttempt = finishAttempt
      let currentSocket: WebSocket
      try {
        currentSocket = new WebSocket(url)
      } catch {
        finishAttempt('network-error')
        handlePreOpenFailure(kind)
        return
      }
      socket = currentSocket
      let opened = false
      let settled = false

      const failBeforeOpen = () => {
        if (socket !== currentSocket || settled) return
        settled = true
        finishAttempt('network-error')
        releaseSocket(true)
        handlePreOpenFailure(kind)
      }

      preOpenTimer = window.setTimeout(
        failBeforeOpen,
        kind === 'ordinary' && ordinaryIndeterminate && boundary !== null
          ? Math.min(
              VIEWER_FETCH_TIMEOUT_MS,
              Math.max(0, boundary - Date.now()),
            )
          : VIEWER_FETCH_TIMEOUT_MS,
      )

      currentSocket.addEventListener('open', () => {
        if (socket !== currentSocket || settled) return
        clearPreOpenTimer()
        const stopBoundary = ordinaryBoundary()
        if (
          kind === 'ordinary' &&
          ordinaryIndeterminate &&
          stopBoundary !== null &&
          Date.now() >= stopBoundary
        ) {
          settled = true
          releaseSocket(true)
          stopRecovery()
          return
        }
        if (hasOpenedSocket) session.invalidatePages()
        hasOpenedSocket = true
        finishAttempt('success')
        opened = true
        ordinaryStartedAt = null
        ordinaryCheckUsed = false
        ordinaryIndeterminate = false
        renewalActive = false
        renewalAttempts = 0
        boundedAttempts = 0
        reconnectStopped = false
        hiddenInterrupted = false
        notifyLiveConnection(true)
        logViewerNetworkEvent({
          channel: 'websocket',
          state: 'open',
          shareableId: artifactId,
        })
        clearStableTimer()
        stableTimer = window.setTimeout(() => {
          reconnectAttempt = 0
          stableTimer = null
        }, 30_000)
        sendPing(currentSocket)
        pingTimer = window.setInterval(
          () => sendPing(currentSocket),
          LIVE_PING_INTERVAL_MS,
        )
        notifyVersionReconcile()

        const reusedRecovery = session.applyRecovery()
        if (!reusedRecovery) {
          session.markAllDirty()
          session.abortRefresh()
          requestCommentRefresh(currentSocket)
        }
      })

      currentSocket.addEventListener('message', (event) => {
        if (socket !== currentSocket) return
        const message = parseLiveMessage(event.data)
        if (!message) return
        if (message.type === 'pong') {
          clearPongTimer()
        } else if (message.type === 'presence') {
          replacePresence(message.users)
        } else if (message.type === 'comments-changed') {
          if (!session.remoteChanged(message)) return
          requestCommentRefresh(currentSocket)
        } else if (message.type === 'view-count-changed') {
          notifyViewCount(message.viewCount)
        } else if (message.type === 'version-changed') {
          notifyVersionChanged(message.currentVersionId)
        }
      })

      currentSocket.addEventListener('close', (event) => {
        if (socket !== currentSocket || settled) return
        settled = true
        releaseSocket()
        const recognizedExpiry =
          event.code === EXPIRY_CODE && event.reason === EXPIRY_REASON
        logViewerNetworkEvent({
          channel: 'websocket',
          state: 'close',
          shareableId: artifactId,
          code: event.code,
          clean: event.wasClean,
          opened,
        })
        if (opened && recognizedExpiry) {
          renewalActive = true
          renewalAttempts = 0
          session.clearRecovery()
          clearRetryTimer()
          session.abortRefresh()
          startSocket('renewal')
          return
        }
        if (opened) {
          clearDisplay()
          if (
            !disposed &&
            !reconnectStopped &&
            document.visibilityState !== 'hidden'
          ) {
            scheduleOrdinaryRetry()
          }
          return
        }
        handlePreOpenFailure(kind)
      })

      currentSocket.addEventListener('error', () => {
        if (socket !== currentSocket || settled) return
        logViewerNetworkEvent({
          channel: 'websocket',
          state: 'error',
          shareableId: artifactId,
          opened,
        })
        try {
          currentSocket.close()
        } catch {
          if (!opened) failBeforeOpen()
        }
      })
    }

    let reconcileAfterRecovery = false
    const explicitRecovery = (reconcile = false) => {
      if (disposed) return
      reconcileAfterRecovery ||= reconcile
      if (
        document.visibilityState === 'hidden' ||
        socket ||
        retryTimer !== null
      ) {
        return
      }
      void runRecoveryCheck().then((result) => {
        if (result.outcome === 'cancelled') return
        if (disposed || document.visibilityState === 'hidden') {
          return
        }
        if (socket || result.outcome !== 'authorized') {
          if (result.outcome !== 'authorized') stopRecovery()
          return
        }
        session.retainRecovery(result.capture, result.threads)
        if (reconcileAfterRecovery) {
          reconcileAfterRecovery = false
          if (!session.applyRecovery()) {
            session.invalidatePages()
            session.markAllDirty()
            requestCommentRefresh(null)
          }
        }
        reconnectStopped = false
        if (!hiddenInterrupted) boundedAttempts = 0
        startSocket(renewalActive ? 'renewal' : 'bounded')
      })
    }

    const onVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        if (!reconnectStopped) hiddenInterrupted = true
        clearRetryTimer()
        cancelRecoveryCheck()
        session.abortRefresh()
        releaseSocket(true)
        clearDisplay()
        return
      }
      if (!socket) explicitRecovery()
    }

    const onMutationSettled = () => {
      if (reconnectStopped && !socket) {
        explicitRecovery(true)
        return
      }
      if (recoveryPromise || session.hasStaleRecovery()) return
      if (session.hasPending()) return
      requestCommentRefresh(socket)
    }

    if (liveEnabled) {
      startSocket('ordinary')
      document.addEventListener('visibilitychange', onVisibilityChange)
    } else {
      notifyLiveConnection(false)
    }
    const unsubscribe = display.subscribeSettlement(onMutationSettled)
    const unsubscribePageAuth = display.onPageAuthError(() =>
      requestCommentRefresh(socket),
    )
    return () => {
      disposed = true
      clearRetryTimer()
      clearStableTimer()
      clearHeartbeat()
      cancelRecoveryCheck()
      session.abortRefresh()
      document.removeEventListener('visibilitychange', onVisibilityChange)
      unsubscribe()
      unsubscribePageAuth()
      session.clearRecovery()
      releaseSocket(true)
      clearDisplay()
    }
  }, [
    committedSessionRef,
    display,
    session,
    artifactId,
    currentUserId,
    isCurrentArtifactId,
    liveEnabled,
  ])
}
