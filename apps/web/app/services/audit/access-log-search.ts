import type { FileAccessType } from '~/lib/audit-log'
import { type AccessLogSegment, SegmentReader } from './access-log-segment'
import {
  type AccessFilter,
  type AccessSearch,
  type AccessSearchPlan,
  firstIdAt,
  type StoredAccess,
  timeOfId,
} from './access-log-store'

export type FileAccessPeriod = { from: number | null; until: number | null }

export type FileAccessPage = {
  before: { createdAt: string; id: string } | null
  limit: number
}

type FileAccessRow = {
  id: string
  type: FileAccessType
  created_at: string
  via: StoredAccess['via']
  actor_user_id: string | null
  actor_email: string | null
  actor_name: string | null
  actor_kind: 'human' | 'bot' | null
  client_name: string | null
  target_id: string
  subject_name: string
}

const SEGMENTS_AT_ONCE = 6
const BEFORE_ACTIVITY_IDS = '!'

const newestFirst = (a: StoredAccess, b: StoredAccess) => b.id - a.id

export function fileAccessReader(
  log: { plan: (search: AccessSearch) => Promise<AccessSearchPlan> },
  bucket: R2Bucket,
  filter: AccessFilter & FileAccessPeriod,
): (page: FileAccessPage) => Promise<FileAccessRow[]> {
  const { from, until, person, file, type } = filter
  const low = from === null ? 0 : firstIdAt(from)
  const readers = new Map<string, SegmentReader>()
  const remaining = new Map<string, StoredAccess[]>()

  async function newestOf(
    segment: AccessLogSegment,
    high: number,
    limit: number,
  ): Promise<StoredAccess[]> {
    const rest = remaining.get(segment.key)
    if (rest) return rest.filter(({ id }) => id < high).slice(0, limit)
    const reader =
      readers.get(segment.key) ??
      new SegmentReader(bucket, segment, { person, file, type })
    readers.set(segment.key, reader)
    const rows = await reader.newest(low, high, limit)
    if (rows.length < limit) {
      remaining.set(segment.key, rows)
      readers.delete(segment.key)
    }
    return rows
  }

  return async ({ before, limit }) => {
    const high = Math.min(
      until === null ? Number.MAX_SAFE_INTEGER : firstIdAt(until),
      before === null ? Number.MAX_SAFE_INTEGER : idBefore(before),
    )
    const { open, segments } = await log.plan({
      person,
      file,
      type,
      low,
      high,
      limit,
    })
    let rows = open.sort(newestFirst).slice(0, limit)
    for (let next = 0; next < segments.length; next += SEGMENTS_AT_ONCE) {
      const oldest = rows.length < limit ? 0 : rows.at(-1)!.id
      const newer = segments
        .slice(next, next + SEGMENTS_AT_ONCE)
        .filter(({ last }) => last > oldest)
      if (newer.length === 0) break
      const found = await Promise.all(
        newer.map((segment) => newestOf(segment, high, limit)),
      )
      rows = [...rows, ...found.flat()].sort(newestFirst).slice(0, limit)
    }
    return rows.map(toRow)
  }
}

function idBefore({ createdAt, id }: NonNullable<FileAccessPage['before']>) {
  return id.startsWith(BEFORE_ACTIVITY_IDS)
    ? Number(id.slice(BEFORE_ACTIVITY_IDS.length))
    : firstIdAt(Date.parse(createdAt) + 1)
}

function toRow(access: StoredAccess): FileAccessRow {
  return {
    id: `${BEFORE_ACTIVITY_IDS}${access.id}`,
    type: access.download ? 'artifact.download' : 'artifact.view',
    created_at: new Date(timeOfId(access.id)).toISOString(),
    via: access.via,
    actor_user_id: access.actor_id,
    actor_email: access.actor_email,
    actor_name: access.actor_name,
    actor_kind: access.actor_kind,
    client_name: access.client,
    target_id: access.file_id,
    subject_name: access.file_name,
  }
}
