import { env } from 'cloudflare:workers'
import { nanoid } from 'nanoid'
import { z } from 'zod'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import {
  deleteArtifact,
  deleteArtifactsByPrefix,
  getArtifact,
  putArtifact,
} from '~/services/storage.server'

export const MeetingContentSchema = z.strictObject({
  transcript: z.array(
    z.strictObject({
      start: z.number().nonnegative(),
      speaker: z.string().max(80),
      text: z.string(),
    }),
  ),
  notes: z.string(),
  app_data: z.record(z.string(), z.unknown()).optional(),
})
type MeetingContent = z.infer<typeof MeetingContentSchema>

export async function putMeetingContent(
  shareableId: string,
  content: MeetingContent,
): Promise<string> {
  const key = `meetings/${shareableId}/${nanoid()}.json`
  await putArtifact(env.BUCKET, key, JSON.stringify(content), {
    contentType: 'application/json',
  })
  return key
}

export async function readMeetingContent(
  key: string,
): Promise<MeetingContent | null> {
  const stored = await getArtifact(env.BUCKET, key)
  if (!stored) {
    console.error('meeting_content_missing', { r2_key: key })
    return null
  }
  return MeetingContentSchema.parse(JSON.parse(await stored.text()))
}

export async function deleteMeetingContent(key: string): Promise<void> {
  try {
    await deleteArtifact(env.BUCKET, key)
  } catch (error) {
    logErrorDiagnostic('meeting_content_delete_failed', error, { r2_key: key })
  }
}

export async function deleteContentsOfMeetings(
  shareableIds: string[],
): Promise<void> {
  for (const id of shareableIds) {
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one meeting at a time bounds the R2 load.
      await deleteArtifactsByPrefix(env.BUCKET, `meetings/${id}/`)
    } catch (error) {
      logErrorDiagnostic('meeting_content_delete_failed', error, {
        shareable_id: id,
      })
    }
  }
}
