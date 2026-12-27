import { sql, type Kysely } from 'kysely'
import { z } from 'zod'
import { nowIso } from '~/lib/datetime'
import { isFlagOn } from '~/lib/feature-flags.server'
import type { MeetingRecord } from '~/lib/meeting'
import type { Visibility } from '~/lib/shareable-types'
import {
  publisherArtifacts,
  recordedMeetings,
  type PublisherAuthority,
} from '~/modules/access'
import { directGrantsSelect } from '~/services/home/home.server'
import type { DB } from '~/types/db'

const TranscriptSchema = z.array(
  z.strictObject({
    start: z.number().nonnegative(),
    speaker: z.string().max(80),
    text: z.string(),
  }),
)

export const MeetingInputSchema = z.strictObject({
  started_at: z.iso.datetime(),
  seconds: z.number().int().nonnegative(),
  transcript: TranscriptSchema,
  notes: z.string(),
  app_data: z.record(z.string(), z.unknown()).optional(),
})
type MeetingInput = z.infer<typeof MeetingInputSchema>

export async function saveMeeting(
  db: Kysely<DB>,
  userId: string,
  authority: PublisherAuthority,
  artifactId: string,
  meeting: MeetingInput,
): Promise<boolean> {
  const saved = await db
    .insertInto('meetings')
    .columns([
      'shareable_id',
      'recorder_user_id',
      'started_at',
      'seconds',
      'transcript',
      'notes',
      'app_data',
      'updated_at',
    ])
    .expression(
      publisherArtifacts(db, userId, authority)
        .where('shareables.id', '=', artifactId)
        .where('shareables.artifact_kind', 'in', ['markdown_page', 'html_page'])
        .select([
          'shareables.id',
          sql.val(userId).as('recorder_user_id'),
          sql.val(meeting.started_at).as('started_at'),
          sql.val(meeting.seconds).as('seconds'),
          sql.val(JSON.stringify(meeting.transcript)).as('transcript'),
          sql.val(meeting.notes).as('notes'),
          sql
            .val(meeting.app_data ? JSON.stringify(meeting.app_data) : null)
            .as('app_data'),
          sql.val(nowIso()).as('updated_at'),
        ]),
    )
    .onConflict((conflict) =>
      conflict
        .column('shareable_id')
        .doUpdateSet((eb) => ({
          started_at: eb.ref('excluded.started_at'),
          seconds: eb.ref('excluded.seconds'),
          transcript: eb.ref('excluded.transcript'),
          notes: eb.ref('excluded.notes'),
          app_data: eb.ref('excluded.app_data'),
          updated_at: eb.ref('excluded.updated_at'),
        }))
        .whereRef(
          'meetings.recorder_user_id',
          '=',
          'excluded.recorder_user_id',
        ),
    )
    .returning('shareable_id')
    .executeTakeFirst()
  return saved !== undefined
}

export type MeetingListItem = {
  id: string
  title: string
  startedAt: string
  seconds: number
  visibility: Visibility
  hasDirectGrants: boolean
}

const MEETINGS_PER_PAGE = 30

export async function listRecordedMeetings(
  db: Kysely<DB>,
  user: { id: string; email: string },
  page: number,
): Promise<{ meetings: MeetingListItem[]; hasOlder: boolean }> {
  const rows = await recordedMeetings(db, user.id)
    .select([
      directGrantsSelect(user.id, user.email),
      'shareables.id',
      'shareables.name',
      'shareables.derived_title',
      'shareables.title_override',
      'shareables.visibility',
      'meetings.started_at',
      'meetings.seconds',
    ])
    .orderBy('meetings.started_at', 'desc')
    .orderBy('shareables.id', 'asc')
    .offset((page - 1) * MEETINGS_PER_PAGE)
    .limit(MEETINGS_PER_PAGE + 1)
    .execute()
  return {
    meetings: rows.slice(0, MEETINGS_PER_PAGE).map((row) => ({
      id: row.id,
      title: row.title_override || row.derived_title || row.name,
      startedAt: row.started_at,
      seconds: row.seconds,
      visibility: row.visibility,
      hasDirectGrants: Boolean(row.has_direct_grants),
    })),
    hasOlder: rows.length > MEETINGS_PER_PAGE,
  }
}

export async function loadRecordedMeeting(
  db: Kysely<DB>,
  user: { id: string; workspaceId: string },
  artifactId: string,
): Promise<MeetingRecord | null> {
  const row = await recordedMeetings(db, user.id)
    .where('shareables.id', '=', artifactId)
    .select(['meetings.transcript', 'meetings.notes'])
    .executeTakeFirst()
  if (!row) return null
  if (!(await isFlagOn('meetings', { workspaceId: user.workspaceId })))
    return null
  return {
    transcript: TranscriptSchema.parse(JSON.parse(row.transcript)),
    notes: row.notes,
  }
}
