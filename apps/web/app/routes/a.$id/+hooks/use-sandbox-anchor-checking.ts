import { useEffect, useEffectEvent, useRef } from 'react'
import { type SandboxLoadState } from '~/lib/sandbox-frame-state'

const ANCHOR_CHECKING_WINDOW_MS = 3000

export type SandboxAnchorCheckingInput = {
  url: string
  loadState: SandboxLoadState
  onAnchorCheckingChange?: (available: boolean) => void
}

export function useSandboxAnchorChecking({
  url,
  loadState,
  onAnchorCheckingChange,
}: SandboxAnchorCheckingInput): void {
  const report = useEffectEvent((available: boolean) => {
    onAnchorCheckingChange?.(available)
  })
  const windowRef = useRef<{ url: string; deadline: number } | null>(null)
  useEffect(() => {
    if (windowRef.current?.url !== url) {
      windowRef.current = {
        url,
        deadline: Date.now() + ANCHOR_CHECKING_WINDOW_MS,
      }
    }
    let timer: number | undefined
    const remaining = windowRef.current.deadline - Date.now()
    if (loadState === 'blocked' || loadState === 'paused') {
      report(false)
    } else if (loadState === 'ready') {
      report(true)
    } else {
      report(remaining > 0)
      if (remaining > 0) {
        timer = window.setTimeout(() => report(false), remaining)
      }
    }
    return () => {
      window.clearTimeout(timer)
      report(false)
    }
  }, [loadState, url])
}
