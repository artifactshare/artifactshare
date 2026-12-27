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
import {
  deleteMeetingContent,
  MeetingContentSchema,
  putMeetingContent,
  readMeetingContent,
} from './meeting-content.server'

export const MeetingInputSchema = MeetingContentSchema.extend({
  started_at: z.iso.datetime(),
  seconds: z.number().int().nonnegative(),
})
type MeetingInput = z.infer<typeof MeetingInputSchema>

export async function saveMeeting(
  db: Kysely<DB>,
  userId: string,
  authority: PublisherAuthority,
  artifactId: string,
  { started_at, seconds, ...content }: MeetingInput,
): Promise<boolean> {
  const target = publisherArtifacts(db, userId, authority)
    .where('shareables.id', '=', artifactId)
    .where('shareables.artifact_kind', 'in', ['markdown_page', 'html_page'])
  const before = await target
    .leftJoin('meetings', 'meetings.shareable_id', 'shareables.id')
    .select('meetings.r2_key')
    .executeTakeFirst()
  if (!before) return false
  const key = await putMeetingContent(artifactId, content)
  const saved = await db
    .insertInto('meetings')
    .columns([
      'shareable_id',
      'recorder_user_id',
      'started_at',
      'seconds',
      'r2_key',
      'transcript',
      'notes',
      'app_data',
      'updated_at',
    ])
    .expression(
      target.select([
        'shareables.id',
        sql.val(userId).as('recorder_user_id'),
        sql.val(started_at).as('started_at'),
        sql.val(seconds).as('seconds'),
        sql.val(key).as('r2_key'),
        sql.val('[]').as('transcript'),
        sql.val('').as('notes'),
        sql.val(null).as('app_data'),
        sql.val(nowIso()).as('updated_at'),
      ]),
    )
    .onConflict((conflict) =>
      conflict
        .column('shareable_id')
        .doUpdateSet((eb) => ({
          started_at: eb.ref('excluded.started_at'),
          seconds: eb.ref('excluded.seconds'),
          r2_key: eb.ref('excluded.r2_key'),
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
  const unused = saved ? before.r2_key : key
  if (unused) await deleteMeetingContent(unused)
  return saved !== undefined
}

const COPY_BATCH = 20

export async function copyMeetingsToR2(db: Kysely<DB>): Promise<void> {
  const rows = await db
    .selectFrom('meetings')
    .select(['shareable_id', 'transcript', 'notes', 'app_data', 'updated_at'])
    .where('r2_key', 'is', null)
    .limit(COPY_BATCH)
    .execute()
  for (const row of rows) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one meeting at a time bounds the memory of the job.
    const key = await putMeetingContent(row.shareable_id, storedContent(row))
    const copied = await db
      .updateTable('meetings')
      .set({ r2_key: key })
      .where('shareable_id', '=', row.shareable_id)
      .where('r2_key', 'is', null)
      .where('updated_at', '=', row.updated_at)
      .returning('shareable_id')
      .executeTakeFirst()
    if (!copied) await deleteMeetingContent(key)
  }
}

function storedContent(row: {
  transcript: string
  notes: string
  app_data: string | null
}) {
  return MeetingContentSchema.parse({
    transcript: JSON.parse(row.transcript),
    notes: row.notes,
    app_data: row.app_data === null ? undefined : JSON.parse(row.app_data),
  })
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
    .select([
      'meetings.r2_key',
      'meetings.transcript',
      'meetings.notes',
      'meetings.app_data',
    ])
    .executeTakeFirst()
  if (!row) return null
  if (!(await isFlagOn('meetings', { workspaceId: user.workspaceId })))
    return null
  const content = row.r2_key
    ? await readMeetingContent(row.r2_key)
    : storedContent(row)
  return content && { transcript: content.transcript, notes: content.notes }
}
