import type { Kysely } from 'kysely'
import type { DB } from '~/types/db'
import { ownedShareables } from './write'

export function recordedMeetings(db: Kysely<DB>, userId: string) {
  return ownedShareables(db, userId)
    .innerJoin('meetings', 'meetings.shareable_id', 'shareables.id')
    .where('meetings.recorder_user_id', '=', userId)
}
