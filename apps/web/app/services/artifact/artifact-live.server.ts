import { env } from 'cloudflare:workers'
import {
  logErrorDiagnostic,
  type ErrorDiagnosticDetail,
} from '~/lib/error-diagnostics.server'

interface ArtifactLiveRoomRpc {
  notifyVersionChanged(currentVersionId: string): Promise<void> | void
  notifyCommentsChanged(
    originMutationId?: string,
    originUserId?: string,
    threadId?: string,
  ): Promise<void> | void
  notifyViewCountChanged(viewCount: number): Promise<void> | void
}

export type ArtifactLiveRooms<Room = ArtifactLiveRoomRpc> = {
  getByName(name: string): Room
}

export function boundArtifactLive(): ArtifactLiveRooms | undefined {
  const live: ArtifactLiveRooms | undefined = env.ARTIFACT_LIVE
  return live
}

export async function notifyArtifactLive<Room>(
  live: ArtifactLiveRooms<Room> | undefined,
  shareableId: string,
  event: string,
  send: (room: Room) => Promise<void> | void,
  detail: ErrorDiagnosticDetail = {},
): Promise<void> {
  if (!live) return
  try {
    await send(live.getByName(shareableId))
  } catch (err) {
    logErrorDiagnostic('artifact_live_notify_failed', err, {
      event,
      shareable_id: shareableId,
      ...detail,
    })
  }
}
