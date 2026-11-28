import { useCallback, useEffect, useEffectEvent, useRef } from 'react'
import { createAnchorResolutionSync } from '~/lib/anchor-resolution-sync'
import { type AnchorResolutionMessage } from '~/lib/csp-reporter'
import { type CommentThreadView } from '~/lib/comments'
import { type SandboxFrameSession } from './use-sandbox-frame-session'

export type SandboxAnchorResolutionsInput = {
  session: SandboxFrameSession
  shareableId: string
  versionId: string
  frameUrl: string
  frameInstance: number
  commentLocation: string | null
  locationScoped: boolean
  commentThreads: ReadonlyArray<CommentThreadView>
  onAnchorResolutions?: (results: AnchorResolutionMessage['results']) => void
}

export type SandboxAnchorResolutions = {
  acceptMessage: (message: AnchorResolutionMessage) => void
  markJumpUnavailable: (threadId: string) => void
}

export function useSandboxAnchorResolutions({
  session,
  shareableId,
  versionId,
  frameUrl,
  frameInstance,
  commentLocation,
  locationScoped,
  commentThreads,
  onAnchorResolutions,
}: SandboxAnchorResolutionsInput): SandboxAnchorResolutions {
  const syncRef = useRef<ReturnType<typeof createAnchorResolutionSync> | null>(
    null,
  )
  const applyResolutions = useEffectEvent(
    (results: AnchorResolutionMessage['results']) => {
      onAnchorResolutions?.(results)
    },
  )
  useEffect(() => {
    const sync = createAnchorResolutionSync(
      `/api/shareables/${encodeURIComponent(shareableId)}/comments`,
      (results) => applyResolutions(results),
    )
    syncRef.current = sync
    return () => {
      sync.dispose()
      syncRef.current = null
    }
  }, [shareableId, versionId, frameUrl, frameInstance, commentLocation])
  useEffect(() => {
    syncRef.current?.reapply()
  }, [commentThreads])

  const acceptMessage = useCallback(
    (message: AnchorResolutionMessage) => {
      if (
        message.token !== session.token.current ||
        message.versionId !== versionId ||
        !commentLocation ||
        message.targetPath !== commentLocation
      )
        return
      const scoped = locationScoped
        ? {
            ...message,
            results: message.results.filter((result) =>
              commentThreads.some(
                (thread) =>
                  thread.id === result.threadId &&
                  thread.subject.kind === 'text' &&
                  thread.subject.targetPath === commentLocation,
              ),
            ),
          }
        : message
      const jump = session.pendingJump.current
      if (
        jump?.location === message.targetPath &&
        scoped.results.some(
          (result) =>
            result.threadId === jump.threadId && result.state !== 'checking',
        )
      )
        session.pendingJump.current = null
      syncRef.current?.accept(scoped)
    },
    [commentLocation, commentThreads, locationScoped, session, versionId],
  )

  const markJumpUnavailable = useCallback(
    (threadId: string) => {
      // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent
      onAnchorResolutions?.([
        {
          threadId,
          state: 'needs-check',
          textStart: null,
          textEnd: null,
          textHash: null,
        },
      ])
    },
    [onAnchorResolutions],
  )

  return { acceptMessage, markJumpUnavailable }
}
