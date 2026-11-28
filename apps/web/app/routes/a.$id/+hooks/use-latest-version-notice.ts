import { useCallback, useEffect, useRef, useState } from 'react'
import { useLatestRef } from '~/hooks/use-latest-ref'
import {
  cfRayFrom,
  fetchJsonWithViewerTimeout,
  logViewerNetworkEvent,
  viewerFetchFailureReason,
} from '~/lib/viewer-network'

const LATEST_VERSION_RECONCILE_COOLDOWN_MS = 30_000
const LATEST_VERSION_FALLBACK_INTERVAL_MS = 5 * 60_000

type LatestVersionCheckKind = 'fallback' | 'reconcile'

export function shouldClearLatestVersionRetryOnLiveAvailable(
  retryKind: LatestVersionCheckKind | null,
): boolean {
  return retryKind === 'fallback'
}

export function shouldPromoteLatestVersionRetry(
  existingKind: LatestVersionCheckKind | null,
  requestedKind: LatestVersionCheckKind,
): boolean {
  return existingKind === 'fallback' && requestedKind === 'reconcile'
}

export type LatestVersionNoticeInput = {
  lookupUrl: string | null
  currentVersionId: string | null
  liveAvailable: boolean
}

export type LatestVersionNotice = {
  hasNewerVersion: boolean
  markVersionChanged: (nextVersionId: string) => void
  reconcile: () => Promise<void>
  clearNewerVersion: () => void
}

export function useLatestVersionNotice({
  lookupUrl: requestedLookupUrl,
  currentVersionId,
  liveAvailable,
}: LatestVersionNoticeInput): LatestVersionNotice {
  const [anonymousLookupDenied, setAnonymousLookupDenied] = useState(false)
  const isAnonymousLookup = requestedLookupUrl?.endsWith('/current-version')
  const lookupUrl =
    isAnonymousLookup && anonymousLookupDenied ? null : requestedLookupUrl
  const anonymousVersionId = isAnonymousLookup ? currentVersionId : null
  const lookupUrlRef = useLatestRef(lookupUrl)
  const currentVersionIdRef = useLatestRef(currentVersionId)
  const liveAvailableRef = useLatestRef(liveAvailable)
  const latestCheckSeqRef = useRef(0)
  const latestCheckAbortRef = useRef<AbortController | null>(null)
  const latestCheckKindRef = useRef<LatestVersionCheckKind | null>(null)
  const latestCheckStartedAtRef = useRef(0)
  const latestCheckRetryTimerRef = useRef<number | null>(null)
  const latestCheckRetryKindRef = useRef<LatestVersionCheckKind | null>(null)
  const [notice, setNotice] = useState(() => ({
    lookupUrl,
    currentVersionId,
    hasNewerVersion: false,
  }))

  if (
    notice.currentVersionId !== currentVersionId ||
    notice.lookupUrl !== lookupUrl
  ) {
    setNotice({ lookupUrl, currentVersionId, hasNewerVersion: false })
  }

  const abortLatestVersionCheck = useCallback((kind?: 'fallback') => {
    if (kind && latestCheckKindRef.current !== kind) return
    latestCheckAbortRef.current?.abort()
    latestCheckAbortRef.current = null
    latestCheckKindRef.current = null
  }, [])

  const clearLatestVersionRetry = useCallback(
    (kind?: LatestVersionCheckKind) => {
      if (latestCheckRetryTimerRef.current === null) return
      if (kind && latestCheckRetryKindRef.current !== kind) return
      window.clearTimeout(latestCheckRetryTimerRef.current)
      latestCheckRetryTimerRef.current = null
      latestCheckRetryKindRef.current = null
    },
    [],
  )

  const markVersionChanged = useCallback(
    (nextVersionId: string) => {
      const current = currentVersionIdRef.current
      if (!current || !lookupUrlRef.current) return
      if (nextVersionId !== current) {
        latestCheckSeqRef.current += 1
      }
      setNotice((previous) =>
        previous.currentVersionId === current
          ? { ...previous, hasNewerVersion: nextVersionId !== current }
          : previous,
      )
    },
    [currentVersionIdRef, lookupUrlRef],
  )

  const checkLatestVersion = useCallback(
    async function checkLatestVersion(
      options: { kind: LatestVersionCheckKind } = {
        kind: 'fallback',
      },
    ) {
      const url = lookupUrlRef.current
      if (!url || !currentVersionIdRef.current) return
      if (liveAvailableRef.current && options.kind !== 'reconcile') return
      const now = Date.now()
      const elapsed = now - latestCheckStartedAtRef.current
      if (elapsed < LATEST_VERSION_RECONCILE_COOLDOWN_MS) {
        const retryDelay = LATEST_VERSION_RECONCILE_COOLDOWN_MS - elapsed
        const scheduleRetry = () => {
          latestCheckRetryTimerRef.current = window.setTimeout(() => {
            latestCheckRetryTimerRef.current = null
            latestCheckRetryKindRef.current = null
            void checkLatestVersion(options)
          }, retryDelay)
          latestCheckRetryKindRef.current = options.kind
        }
        if (
          latestCheckRetryTimerRef.current !== null &&
          shouldPromoteLatestVersionRetry(
            latestCheckRetryKindRef.current,
            options.kind,
          )
        ) {
          clearLatestVersionRetry('fallback')
        }
        if (latestCheckRetryTimerRef.current === null) {
          scheduleRetry()
        }
        return
      }
      clearLatestVersionRetry()
      latestCheckStartedAtRef.current = now
      const seq = latestCheckSeqRef.current + 1
      latestCheckSeqRef.current = seq
      latestCheckAbortRef.current?.abort()
      const controller = new AbortController()
      latestCheckAbortRef.current = controller
      latestCheckKindRef.current = options.kind
      const result = await fetchJsonWithViewerTimeout<{
        currentVersionId?: unknown
      }>(url, {
        headers: { accept: 'application/json' },
        signal: controller.signal,
      }).catch((error: unknown) => {
        logViewerNetworkEvent({
          channel: 'fetch',
          purpose: 'versions',
          state: 'failed',
          reason: viewerFetchFailureReason(error),
        })
        return null
      })
      if (latestCheckAbortRef.current === controller) {
        latestCheckAbortRef.current = null
        latestCheckKindRef.current = null
      }
      const response = result?.response
      if (!response?.ok) {
        if (response) {
          logViewerNetworkEvent({
            channel: 'fetch',
            purpose: 'versions',
            state: 'response-error',
            status: response.status,
            cfRay: cfRayFrom(response),
          })
        }
        if (
          response?.status === 404 &&
          url.endsWith('/current-version') &&
          seq === latestCheckSeqRef.current &&
          url === lookupUrlRef.current &&
          !controller.signal.aborted
        ) {
          lookupUrlRef.current = null
          latestCheckSeqRef.current += 1
          clearLatestVersionRetry()
          setAnonymousLookupDenied(true)
        }
        return
      }
      const body = result?.body ?? null
      if (typeof body?.currentVersionId !== 'string') return
      if (seq !== latestCheckSeqRef.current || url !== lookupUrlRef.current)
        return
      markVersionChanged(body.currentVersionId)
    },
    [
      lookupUrlRef,
      clearLatestVersionRetry,
      currentVersionIdRef,
      liveAvailableRef,
      markVersionChanged,
    ],
  )

  useEffect(() => {
    latestCheckStartedAtRef.current = 0
  }, [lookupUrl, anonymousVersionId])

  useEffect(() => {
    latestCheckSeqRef.current += 1
    clearLatestVersionRetry()
    abortLatestVersionCheck()
    return () => {
      latestCheckSeqRef.current += 1
      clearLatestVersionRetry()
      abortLatestVersionCheck()
    }
  }, [
    abortLatestVersionCheck,
    lookupUrl,
    currentVersionId,
    clearLatestVersionRetry,
  ])

  useEffect(() => {
    if (!liveAvailable) return
    if (
      shouldClearLatestVersionRetryOnLiveAvailable(
        latestCheckRetryKindRef.current,
      )
    ) {
      clearLatestVersionRetry('fallback')
    }
    if (latestCheckKindRef.current === 'fallback') {
      latestCheckSeqRef.current += 1
      abortLatestVersionCheck('fallback')
    }
  }, [abortLatestVersionCheck, clearLatestVersionRetry, liveAvailable])

  useEffect(() => {
    if (!lookupUrl || liveAvailable) return
    void checkLatestVersion({ kind: 'fallback' })
    const interval = window.setInterval(() => {
      void checkLatestVersion({ kind: 'fallback' })
    }, LATEST_VERSION_FALLBACK_INTERVAL_MS)
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') {
        void checkLatestVersion({ kind: 'fallback' })
      }
    }
    document.addEventListener('visibilitychange', onVisibilityChange)
    return () => {
      window.clearInterval(interval)
      document.removeEventListener('visibilitychange', onVisibilityChange)
    }
  }, [checkLatestVersion, liveAvailable, lookupUrl, anonymousVersionId])

  return {
    hasNewerVersion: notice.hasNewerVersion,
    markVersionChanged,
    reconcile: useCallback(
      () => checkLatestVersion({ kind: 'reconcile' }),
      [checkLatestVersion],
    ),
    clearNewerVersion: useCallback(
      () =>
        setNotice((previous) => ({
          ...previous,
          hasNewerVersion: false,
        })),
      [],
    ),
  }
}
