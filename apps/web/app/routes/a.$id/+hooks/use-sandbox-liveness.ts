import { useEffect } from 'react'
import { useEventListener } from '~/hooks/use-event-listener'
import {
  shouldStartLivenessCheck,
  shouldStartLivenessProbe,
  type SandboxLoadState,
} from '~/lib/sandbox-frame-state'
import { type SandboxFrameSession } from './use-sandbox-frame-session'

const READY_FALLBACK_MS = 3000
const LIVENESS_PROBE_DELAY_MS = 500

export type SandboxLivenessInput = {
  session: SandboxFrameSession
  loadState: SandboxLoadState
  probeCycle: number
  greetFrame: () => void
  probe: (generation: number) => Promise<void>
  onResume: () => void
}

export function useSandboxLiveness({
  session,
  loadState,
  probeCycle,
  greetFrame,
  probe,
  onResume,
}: SandboxLivenessInput): void {
  useEffect(() => {
    if (loadState !== 'loading') return
    greetFrame()
    const generation = session.navigationId.current
    // The ready fallback: a document that never answers a ready-check is
    // probed instead of waiting forever. The timer belongs to this effect, so
    // leaving 'loading' or unmounting clears it, and nothing else has to.
    const fallback = window.setTimeout(() => {
      void probe(generation)
    }, READY_FALLBACK_MS)
    return () => window.clearTimeout(fallback)
  }, [session, loadState, probeCycle, greetFrame, probe])

  const resume = (
    event: 'visibilitychange' | 'pageshow',
    pageShowPersisted = false,
  ) => {
    if (
      !shouldStartLivenessCheck(
        event,
        document.visibilityState,
        pageShowPersisted,
      )
    )
      return
    const generation = session.navigationId.current
    greetFrame()
    window.setTimeout(() => {
      if (!shouldStartLivenessProbe(generation, session.navigationId.current))
        return
      onResume()
    }, LIVENESS_PROBE_DELAY_MS)
  }
  useEventListener('document', 'visibilitychange', () =>
    resume('visibilitychange'),
  )
  useEventListener('window', 'pageshow', (event) =>
    resume('pageshow', event.persisted),
  )
}
