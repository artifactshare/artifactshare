import { useState } from 'react'

export type PendingJump = { threadId: string; location: string }

type Slot<Value> = { current: Value }

export type SandboxFrameSession = {
  navigationId: Slot<number>
  destination: Slot<number>
  jumpGeneration: Slot<number>
  automaticRecoveryAttempts: Slot<number>
  pendingJump: Slot<PendingJump | null>
  challenge: Slot<string | null>
  acknowledgedChallenge: Slot<string | null>
  token: Slot<string | null>
  staticSiteAuthAt: Slot<number>
  supersedePendingDestination: () => void
}

export function useSandboxFrameSession(): SandboxFrameSession {
  const [session] = useState<SandboxFrameSession>(() => {
    const destination = { current: 0 }
    const jumpGeneration = { current: 0 }
    return {
      navigationId: { current: 0 },
      destination,
      jumpGeneration,
      automaticRecoveryAttempts: { current: 0 },
      pendingJump: { current: null },
      challenge: { current: null },
      acknowledgedChallenge: { current: null },
      token: { current: null },
      staticSiteAuthAt: { current: Date.now() },
      supersedePendingDestination: () => {
        destination.current += 1
        jumpGeneration.current += 1
      },
    }
  })
  return session
}
