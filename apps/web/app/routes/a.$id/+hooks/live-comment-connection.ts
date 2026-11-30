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

export type LiveConnectionEnvironment = {
  createSocket: (url: URL) => WebSocket
  fetchThreads: (
    artifactId: string,
    signal: AbortSignal,
  ) => Promise<{ response: Response; body: unknown }>
  isHidden: () => boolean
  onVisibilityChange: (listener: () => void) => () => void
  random: () => number
}

export type LiveConnectionPhase =
  | {
      kind: 'ordinary'
      startedAt: number | null
      checkUsed: boolean
      indeterminate: boolean
    }
  | { kind: 'bounded'; attempts: number; interruptedByHide: boolean }
  | { kind: 'renewal'; attempts: number }
  | { kind: 'stopped' }

const ORDINARY = {
  kind: 'ordinary',
  startedAt: null,
  checkUsed: false,
  indeterminate: false,
} as const satisfies LiveConnectionPhase

export const browserLiveEnvironment: LiveConnectionEnvironment = {
  createSocket: (url) => new WebSocket(url),
  fetchThreads: (artifactId, signal) =>
    fetchCommentThreads<unknown>(artifactId, signal, {
      requireJson: true,
      commentDiagnostic: { operation: 'recovery' },
    }),
  isHidden: () => document.visibilityState === 'hidden',
  onVisibilityChange: (listener) => {
    document.addEventListener('visibilitychange', listener)
    return () => document.removeEventListener('visibilitychange', listener)
  },
  random: () => Math.random(),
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

export function startLiveCommentConnection(
  {
    artifactId,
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
  }: LiveCommentConnectionInput,
  env: LiveConnectionEnvironment = browserLiveEnvironment,
  observe?: (phase: LiveConnectionPhase) => void,
): () => void {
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

  let phase: LiveConnectionPhase = ORDINARY
  const enter = (next: LiveConnectionPhase) => {
    phase = next
    observe?.(next)
  }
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
  const clearHeartbeat = () => {
    if (pingTimer !== null) window.clearInterval(pingTimer)
    pingTimer = null
    if (pongTimer !== null) window.clearTimeout(pongTimer)
    pongTimer = null
  }
  const clearPongTimer = () => {
    if (pongTimer === null) return
    window.clearTimeout(pongTimer)
    pongTimer = null
  }
  const clearDisplay = () => {
    onLiveConnectionChanged?.(false)
    onPresenceReplaced(emptyPresence)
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
    enter({ kind: 'stopped' })
    clearRetryTimer()
    releaseSocket(true)
    cancelRecoveryCheck()
    clearDisplay()
  }
  const requestCommentRefresh = (ownerSocket: WebSocket | null) => {
    void session.requestRefresh().then((result) => {
      if (
        result !== 'close-connection' ||
        disposed ||
        env.isHidden() ||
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
        const result = await env.fetchThreads(artifactId, controller.signal)
        completion = classifyLiveRecoveryResponse(result.response, result.body)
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

  const canReconnect = () =>
    !disposed && phase.kind !== 'stopped' && !env.isHidden()

  const ordinaryExpired = () =>
    phase.kind === 'ordinary' &&
    phase.indeterminate &&
    phase.startedAt !== null &&
    Date.now() >= phase.startedAt + ORDINARY_STOP_AFTER_MS

  const scheduleBoundedAttempt = (delay: number) => {
    if (phase.kind !== 'bounded' && phase.kind !== 'renewal') return
    delay += env.random() * Math.min(250, delay / 4)
    logViewerNetworkEvent({
      channel: 'websocket',
      state: 'reconnect-scheduled',
      shareableId: artifactId,
      attempt: phase.attempts + 1,
      delay,
    })
    clearRetryTimer()
    retryTimer = window.setTimeout(() => {
      retryTimer = null
      if (!canReconnect() || socket) return
      startSocket()
    }, delay)
  }

  const finishRenewalFailure = async (attempts: number) => {
    if (attempts === 1) {
      const result = await runRecoveryCheck()
      if (result.outcome === 'cancelled') return
      if (disposed || phase.kind !== 'renewal' || env.isHidden()) return
      if (result.outcome !== 'authorized') {
        stopRecovery()
        return
      }
      session.retainRecovery(result.capture, result.threads)
      scheduleBoundedAttempt(2_000)
      return
    }
    if (attempts === 2) {
      scheduleBoundedAttempt(4_000)
      return
    }
    stopRecovery()
  }

  const runOrdinaryCheck = () => {
    if (phase.kind !== 'ordinary' || phase.startedAt === null) return
    enter({ ...phase, checkUsed: true })
    void runRecoveryCheck(phase.startedAt + ORDINARY_STOP_AFTER_MS).then(
      (result) => {
        if (result.outcome === 'cancelled') return
        if (!canReconnect() || phase.kind !== 'ordinary') return
        if (phase.startedAt === null) return
        if (result.outcome === 'denied') {
          stopRecovery()
          return
        }
        if (result.outcome === 'authorized') {
          session.retainRecovery(result.capture, result.threads)
          enter({ kind: 'bounded', attempts: 0, interruptedByHide: false })
          startSocket()
          return
        }
        enter({ ...phase, indeterminate: true })
        scheduleOrdinaryRetry()
      },
    )
  }

  const scheduleOrdinaryRetry = () => {
    if (!canReconnect() || phase.kind !== 'ordinary') return
    if (ordinaryExpired()) {
      stopRecovery()
      return
    }
    const base = Math.min(1000 * 2 ** reconnectAttempt, 30_000)
    let delay = Math.min(base + env.random() * Math.min(250, base / 4), 30_000)
    reconnectAttempt += 1
    if (phase.indeterminate && phase.startedAt !== null) {
      delay = Math.min(
        delay,
        Math.max(0, phase.startedAt + ORDINARY_STOP_AFTER_MS - Date.now()),
      )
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
      if (!canReconnect() || socket || phase.kind !== 'ordinary') return
      if (ordinaryExpired()) {
        stopRecovery()
        return
      }
      if (
        phase.startedAt !== null &&
        Date.now() - phase.startedAt >= ORDINARY_CHECK_AFTER_MS &&
        !phase.checkUsed
      ) {
        runOrdinaryCheck()
        return
      }
      startSocket()
    }, delay)
  }

  const handlePreOpenFailure = () => {
    if (!canReconnect()) return
    switch (phase.kind) {
      case 'renewal':
        void finishRenewalFailure(phase.attempts)
        return
      case 'bounded':
        if (phase.attempts === 1) scheduleBoundedAttempt(2_000)
        else if (phase.attempts === 2) scheduleBoundedAttempt(4_000)
        else stopRecovery()
        return
      case 'ordinary':
        if (phase.startedAt === null) enter({ ...phase, startedAt: Date.now() })
        scheduleOrdinaryRetry()
        return
      case 'stopped':
        return
    }
  }

  const connected = (currentSocket: WebSocket) => {
    if (hasOpenedSocket) session.invalidatePages()
    hasOpenedSocket = true
    enter(ORDINARY)
    onLiveConnectionChanged?.(true)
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
    onVersionReconcile?.()
    if (!session.applyRecovery()) {
      session.markAllDirty()
      session.abortRefresh()
      requestCommentRefresh(currentSocket)
    }
  }

  function startSocket() {
    if (!canReconnect() || socket) return
    if (
      (phase.kind === 'renewal' || phase.kind === 'bounded') &&
      phase.attempts >= 3
    ) {
      stopRecovery()
      return
    }
    if (phase.kind === 'renewal' || phase.kind === 'bounded')
      enter({ ...phase, attempts: phase.attempts + 1 })
    if (ordinaryExpired()) {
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
      currentSocket = env.createSocket(url)
    } catch {
      finishAttempt('network-error')
      handlePreOpenFailure()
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
      handlePreOpenFailure()
    }

    preOpenTimer = window.setTimeout(
      failBeforeOpen,
      phase.kind === 'ordinary' &&
        phase.indeterminate &&
        phase.startedAt !== null
        ? Math.min(
            VIEWER_FETCH_TIMEOUT_MS,
            Math.max(0, phase.startedAt + ORDINARY_STOP_AFTER_MS - Date.now()),
          )
        : VIEWER_FETCH_TIMEOUT_MS,
    )

    currentSocket.addEventListener('open', () => {
      if (socket !== currentSocket || settled) return
      clearPreOpenTimer()
      if (ordinaryExpired()) {
        settled = true
        releaseSocket(true)
        stopRecovery()
        return
      }
      finishAttempt('success')
      opened = true
      connected(currentSocket)
    })

    currentSocket.addEventListener('message', (event) => {
      if (socket !== currentSocket) return
      const message = parseLiveMessage(event.data)
      if (!message) return
      switch (message.type) {
        case 'pong':
          clearPongTimer()
          return
        case 'presence':
          onPresenceReplaced(message.users)
          return
        case 'comments-changed':
          if (session.remoteChanged(message))
            requestCommentRefresh(currentSocket)
          return
        case 'view-count-changed':
          onViewCountChanged?.(message.viewCount)
          return
        case 'version-changed':
          onVersionChanged?.(message.currentVersionId)
          return
      }
    })

    currentSocket.addEventListener('close', (event) => {
      if (socket !== currentSocket || settled) return
      settled = true
      releaseSocket()
      logViewerNetworkEvent({
        channel: 'websocket',
        state: 'close',
        shareableId: artifactId,
        code: event.code,
        clean: event.wasClean,
        opened,
      })
      if (!opened) {
        handlePreOpenFailure()
        return
      }
      if (event.code === EXPIRY_CODE && event.reason === EXPIRY_REASON) {
        enter({ kind: 'renewal', attempts: 0 })
        session.clearRecovery()
        clearRetryTimer()
        session.abortRefresh()
        startSocket()
        return
      }
      clearDisplay()
      scheduleOrdinaryRetry()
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
    if (env.isHidden() || socket || retryTimer !== null) return
    void runRecoveryCheck().then((result) => {
      if (result.outcome === 'cancelled') return
      if (disposed || env.isHidden()) return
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
      if (phase.kind !== 'renewal')
        enter({
          kind: 'bounded',
          attempts:
            phase.kind === 'bounded' && phase.interruptedByHide
              ? phase.attempts
              : 0,
          interruptedByHide:
            phase.kind === 'bounded' && phase.interruptedByHide,
        })
      startSocket()
    })
  }

  const onVisibilityChange = () => {
    if (env.isHidden()) {
      if (phase.kind === 'bounded') enter({ ...phase, interruptedByHide: true })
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
    if (phase.kind === 'stopped' && !socket) {
      explicitRecovery(true)
      return
    }
    if (recoveryPromise || session.hasStaleRecovery()) return
    if (session.hasPending()) return
    requestCommentRefresh(socket)
  }

  let stopWatchingVisibility = () => {}
  if (liveEnabled) {
    startSocket()
    stopWatchingVisibility = env.onVisibilityChange(onVisibilityChange)
  } else {
    onLiveConnectionChanged?.(false)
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
    stopWatchingVisibility()
    unsubscribe()
    unsubscribePageAuth()
    session.clearRecovery()
    releaseSocket(true)
    clearDisplay()
  }
}
