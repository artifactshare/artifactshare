import { useEffect, useMemo, useRef } from 'react'
import { PARENT_MESSAGE_SOURCE } from '@artifactshare/viewer-kit/reporter-constants'
import { commentLocationHref } from '@artifactshare/viewer-kit/reporter/comment-location'
import { type CommentThreadView } from '~/lib/comments'
import { type SandboxLoadState } from '~/lib/sandbox-frame-state'
import {
  type PendingJump,
  type SandboxFrameSession,
} from './use-sandbox-frame-session'

export type SandboxCommentJumpInput = {
  session: SandboxFrameSession
  frameRef: { current: HTMLIFrameElement | null }
  loadState: SandboxLoadState
  locationScoped: boolean
  commentThreads: ReadonlyArray<CommentThreadView>
  commentLocation: string | null
  targetThreadId: string | null
  targetRequest: number
  fallbackToIndex: boolean
  trustedMessageOrigin: string
  servedLocation: (location: string | null) => string | null
  navigateFrame: (
    destination: string,
    isCurrent: () => boolean,
    jump: PendingJump | null,
  ) => void
  markJumpUnavailable: (threadId: string) => void
}

export function useSandboxCommentJump({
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
}: SandboxCommentJumpInput): void {
  const targetLocation = useMemo(() => {
    if (!locationScoped || !targetThreadId) return null
    const thread = commentThreads.find((item) => item.id === targetThreadId)
    return thread?.subject.kind === 'text' ? thread.subject.targetPath : null
  }, [locationScoped, targetThreadId, commentThreads])
  const jumpRequestRef = useRef<string | null>(null)
  useEffect(() => {
    const request =
      targetThreadId && targetLocation
        ? `${targetRequest}\n${targetThreadId}\n${targetLocation}`
        : null
    if (request && targetLocation !== commentLocation && loadState !== 'ready')
      return
    if (request === jumpRequestRef.current) return
    jumpRequestRef.current = request
    session.jumpGeneration.current += 1
    session.pendingJump.current = null
    if (!request || !targetThreadId || !targetLocation) return
    if (targetLocation === commentLocation) return
    const generation = session.jumpGeneration.current
    const href = servedLocation(targetLocation)
      ? commentLocationHref(targetLocation, fallbackToIndex)
      : null
    if (!href) {
      markJumpUnavailable(targetThreadId)
      return
    }
    // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent
    navigateFrame(
      new URL(href, trustedMessageOrigin).href,
      () => generation === session.jumpGeneration.current,
      { threadId: targetThreadId, location: targetLocation },
    )
  }, [
    markJumpUnavailable,
    navigateFrame,
    session,
    targetRequest,
    targetThreadId,
    targetLocation,
    commentLocation,
    servedLocation,
    fallbackToIndex,
    trustedMessageOrigin,
    loadState,
  ])

  useEffect(() => {
    if (!targetThreadId || loadState !== 'ready') return
    if (locationScoped && targetLocation !== commentLocation) return
    frameRef.current?.contentWindow?.postMessage(
      {
        source: PARENT_MESSAGE_SOURCE,
        kind: 'scroll-to-comment',
        threadId: targetThreadId,
      },
      trustedMessageOrigin,
    )
  }, [
    frameRef,
    loadState,
    targetRequest,
    targetThreadId,
    trustedMessageOrigin,
    locationScoped,
    targetLocation,
    commentLocation,
  ])
}
