import { useEffect, useEffectEvent } from 'react'
import {
  type LiveCommentConnectionInput,
  type ViewerPresence,
  startLiveCommentConnection,
} from './live-comment-connection'

export {
  classifyLiveRecoveryResponse,
  emptyPresence,
  parseLiveMessage,
  type CommentDisplay,
  type LiveCommentConnectionInput,
  type ViewerPresence,
} from './live-comment-connection'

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
  useEffect(
    () =>
      startLiveCommentConnection({
        artifactId,
        currentUserId,
        liveEnabled,
        display,
        session,
        committedSessionRef,
        isCurrentArtifactId,
        onPresenceReplaced: (presence) => replacePresence(presence),
        onViewCountChanged: (viewCount) => notifyViewCount(viewCount),
        onVersionChanged: (versionId) => notifyVersionChanged(versionId),
        onVersionReconcile: () => notifyVersionReconcile(),
        onLiveConnectionChanged: (connected) => notifyLiveConnection(connected),
      }),
    [
      committedSessionRef,
      display,
      session,
      artifactId,
      currentUserId,
      isCurrentArtifactId,
      liveEnabled,
    ],
  )
}
