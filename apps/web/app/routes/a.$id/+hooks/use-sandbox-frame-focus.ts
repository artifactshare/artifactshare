import { useCallback, useEffect, useRef, type RefObject } from 'react'
import { useEventListener } from '~/hooks/use-event-listener'
import { type SandboxLoadState } from '~/lib/sandbox-frame-state'

export type SandboxFrameFocusInput = {
  frameRef: { current: HTMLIFrameElement | null }
  loadState: SandboxLoadState
  startsWithCommentTarget: boolean
}

export type SandboxFrameFocus = {
  primaryActionRef: RefObject<HTMLButtonElement | null>
  focusFrame: () => void
  offerInitialFocus: () => void
  noteFrameAnswered: (answered: boolean) => void
  requestFocusAfterRetry: () => void
  keepPanelFocusThroughRecovery: () => void
  focusAfterRetryRequested: () => boolean
  focusFrameAfterRetry: () => void
}

export function useSandboxFrameFocus({
  frameRef,
  loadState,
  startsWithCommentTarget,
}: SandboxFrameFocusInput): SandboxFrameFocus {
  const primaryActionRef = useRef<HTMLButtonElement>(null)
  const initialFocusRef = useRef<'pending' | 'settled'>(
    startsWithCommentTarget ? 'settled' : 'pending',
  )
  const readerActedRef = useRef(false)
  const frameAnsweredRef = useRef(false)
  const focusAfterRetryRef = useRef(false)

  const focusFrame = useCallback(() => {
    requestAnimationFrame(() => {
      const active = document.activeElement
      if (active !== document.body && active !== frameRef.current) return
      frameRef.current?.focus({ preventScroll: true })
    })
  }, [frameRef])

  const offerInitialFocus = useCallback(() => {
    if (initialFocusRef.current === 'settled' || !frameAnsweredRef.current)
      return
    if (document.visibilityState !== 'visible') return
    initialFocusRef.current = 'settled'
    if (readerActedRef.current) return
    const selection = window.getSelection()
    if (selection && !selection.isCollapsed) return
    // A task, not an animation frame: a page that is not painting yet still
    // receives the focus, and the same guard keeps a control chosen meanwhile.
    window.setTimeout(() => {
      if (readerActedRef.current) return
      const active = document.activeElement
      if (active !== document.body && active !== frameRef.current) return
      frameRef.current?.focus({ preventScroll: true })
    }, 0)
  }, [frameRef])

  const noteReaderActed = (event: Event) => {
    if (event.target === frameRef.current) return
    readerActedRef.current = true
  }
  useEventListener('window', 'pointerdown', noteReaderActed, { capture: true })
  useEventListener('window', 'keydown', noteReaderActed, { capture: true })
  useEventListener('document', 'focusin', noteReaderActed, { capture: true })
  useEventListener('document', 'visibilitychange', () => offerInitialFocus())

  useEffect(() => {
    if (
      (loadState !== 'blocked' && loadState !== 'paused') ||
      !focusAfterRetryRef.current
    )
      return
    focusAfterRetryRef.current = false
    requestAnimationFrame(() => {
      primaryActionRef.current?.focus({ preventScroll: true })
    })
  }, [loadState])

  const noteFrameAnswered = useCallback((answered: boolean) => {
    frameAnsweredRef.current = answered
  }, [])
  const requestFocusAfterRetry = useCallback(() => {
    focusAfterRetryRef.current = true
  }, [])
  const keepPanelFocusThroughRecovery = useCallback(() => {
    const frame = frameRef.current
    const active = document.activeElement
    if (active !== frame && frame?.parentElement?.contains(active))
      requestFocusAfterRetry()
  }, [frameRef, requestFocusAfterRetry])
  const focusAfterRetryRequested = useCallback(
    () => focusAfterRetryRef.current,
    [],
  )
  const focusFrameAfterRetry = useCallback(() => {
    if (!focusAfterRetryRef.current) return
    focusAfterRetryRef.current = false
    focusFrame()
  }, [focusFrame])

  return {
    primaryActionRef,
    focusFrame,
    offerInitialFocus,
    noteFrameAnswered,
    requestFocusAfterRetry,
    keepPanelFocusThroughRecovery,
    focusAfterRetryRequested,
    focusFrameAfterRetry,
  }
}
