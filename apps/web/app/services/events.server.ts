import type { Kysely, RawBuilder } from 'kysely'
import { sql } from 'kysely'
import { nanoid } from 'nanoid'
import { localDayKeyFromTimezone, nowIso } from '~/lib/datetime'
import { timezoneDayUtcRange } from '~/lib/timezone-boundary.server'
import {
  canonicalViewerTimezone,
  DEFAULT_VIEWER_TIMEZONE,
} from '~/lib/viewer-timezone.server'
import type { DB } from '~/types/db'
import type { Visibility } from '~/lib/shareable-types'
import {
  visibleVersionSql,
  visibleFiles,
  workspaceAccessRevokedSql,
  type ProjectAccess,
  type ShareableScope,
} from '~/modules/access'
import { displayTitleSql } from '~/lib/display-title-sql.server'
import {
  FEED_ACTIVITY_TYPES,
  RETAINED_ACTIVITY_TYPES,
  type FeedActivityType,
} from '~/lib/activity-kinds'

export { timezoneDayUtcRange } from '~/lib/timezone-boundary.server'

export function resolveFeedTimezone(
  cursor: FeedCursor | undefined,
  timeZone: string,
): string {
  const cursorTimeZone = canonicalViewerTimezone(cursor?.timeZone)
  if (cursorTimeZone) return cursorTimeZone
  return canonicalViewerTimezone(timeZone) ?? DEFAULT_VIEWER_TIMEZONE
}

type EventDb = Kysely<DB>
// D1 は 1 statement あたり 100 bindings。canListSql は 3、scope は 1 で、key ごとに
// view 9、version 3、comment 4、add 4、view digest 5 を足しても上限内に収まる値。
const RECOUNT_KEY_CHUNK_SIZE = 10
const VERSION_RECOUNT_KEY_CHUNK_SIZE = 28
const COMMENT_RECOUNT_KEY_CHUNK_SIZE = 20
const ADD_RECOUNT_KEY_CHUNK_SIZE = 20
const VIEW_DIGEST_KEY_CHUNK_SIZE = 18

export type FeedUser = {
  id: string
  workspaceId: string
  email: string
  emailVerified: boolean
}
export type FeedCursor = {
  createdAt: string
  id: string
  timeZone: string
}
export type FeedEventRow = {
  id: string
  type: FeedActivityType | 'project_shared'
  shareableId: string
  shareableTitle: string
  actorId: string | null
  actorName: string | null
  versionNumber: number | null
  versionStart: number | null
  versionEnd: number | null
  versionAuthorCount: number | null
  commentBody: string | null
  viewUniqueCount: number | null
  anonymousViewCount: number | null
  viewedFileCount: number | null
  viewTopItems: { shareableId: string; title: string; count: number }[] | null
  commentCount: number | null
  createdAt: string
  dayKey: string
  addCount?: number | null
  containerId?: string | null
  containerName?: string | null
  containerKind?: DB['artifact_containers']['kind'] | null
  isViewerInbox: boolean
}
export type FeedEventsResult = {
  rows: FeedEventRow[]
  nextCursor: FeedCursor | null
  hasMore: boolean
}

function feedShareables(db: EventDb, scope: ShareableScope, now: string) {
  return visibleFiles(db, scope, now).selectAll().as('shareables')
}

function workspaceScope(user: FeedUser): ShareableScope {
  return {
    kind: 'workspace',
    viewerUserId: user.id,
    workspaceId: user.workspaceId,
  }
}

function mineScopeSql(user: FeedUser) {
  return sql<boolean>`(shareables.workspace_id = ${user.workspaceId} OR EXISTS (SELECT 1 FROM project_members pm WHERE pm.container_id = shareables.container_id AND pm.user_id = ${user.id}))`
}

// invariant: the unary plus keeps the planner on the file's own index
// (test: apps/web/app/d1-tests/hot-query-rows-read.test.ts)
function fileActivityOfType(type: FeedActivityType) {
  return sql<boolean>`+activities.type = ${type}`
}

type FeedSlice = 'all' | 'mine' | 'project'

type FeedSliceRules = {
  concernsViewer: boolean
  viewDigest: boolean
  foldsRuns: boolean
}

const FEED_SLICES = {
  all: { concernsViewer: false, viewDigest: false, foldsRuns: false },
  project: { concernsViewer: false, viewDigest: false, foldsRuns: false },
  mine: { concernsViewer: true, viewDigest: true, foldsRuns: true },
} as const satisfies Record<FeedSlice, FeedSliceRules>

function feedScope(
  slice: FeedSlice,
  user: FeedUser,
  project: ProjectAccess | undefined,
): ShareableScope {
  if (slice === 'project') return { kind: 'project', project: project! }
  if (slice === 'all') return workspaceScope(user)
  return { kind: 'everywhere', viewerUserId: user.id }
}

type FeedContext = {
  db: EventDb
  user: FeedUser
  scope: ShareableScope
  rules: FeedSliceRules
  timeZone: string
  now: string
}

type FeedBatchRow = Awaited<ReturnType<typeof readFeedBatch>>[number]

export async function listFeedEvents(
  db: EventDb,
  {
    user,
    slice,
    cursor,
    timeZone,
    targetRows,
    maxRawEvents,
    project,
  }: {
    user: FeedUser
    timeZone: string
    cursor?: FeedCursor
    targetRows: number
    maxRawEvents: number
  } & (
    | { slice: 'all' | 'mine'; project?: undefined }
    | { slice: 'project'; project: ProjectAccess }
  ),
): Promise<FeedEventsResult> {
  const context: FeedContext = {
    db,
    user,
    scope: feedScope(slice, user, project),
    rules: FEED_SLICES[slice],
    timeZone: resolveFeedTimezone(cursor, timeZone),
    now: nowIso(),
  }
  const rows: FeedEventRow[] = []
  let current = cursor
  let consumed = 0
  let hasMore = false
  while (rows.length < targetRows && consumed < maxRawEvents) {
    const limit = Math.min(100, maxRawEvents - consumed)
    const batch = await readFeedBatch(context, current, limit)
    consumed += batch.length
    if (!batch.length) break
    const aggregates = await readBatchAggregates(context, batch)
    let stoppedMidBatch = false
    for (const [index, row] of batch.entries()) {
      current = {
        createdAt: row.createdAt,
        id: row.id,
        timeZone: context.timeZone,
      }
      const feedRow = toFeedRow(context, row, aggregates)
      if (isFoldedIntoEarlierRow(rows, feedRow, context.rules)) continue
      rows.push(feedRow)
      if (rows.length >= targetRows) {
        stoppedMidBatch = index < batch.length - 1
        break
      }
    }
    hasMore = batch.length === limit || stoppedMidBatch
    if (batch.length < limit) break
  }
  return {
    rows,
    nextCursor: current ?? null,
    hasMore: hasMore || consumed >= maxRawEvents,
  }
}

async function readFeedBatch(
  context: FeedContext,
  cursor: FeedCursor | undefined,
  limit: number,
) {
  const [activities, shares] = await Promise.all([
    readActivityRows(context, cursor, limit),
    readProjectShareRows(context, cursor, limit),
  ])
  return [...activities, ...shares]
    .sort(
      (a, b) =>
        compareText(b.createdAt, a.createdAt) || compareText(b.id, a.id),
    )
    .slice(0, limit)
}

function compareText(a: string, b: string) {
  return a < b ? -1 : a > b ? 1 : 0
}

function projectShareConcernsViewerSql(user: FeedUser) {
  return sql<boolean>`(
    EXISTS (
      SELECT 1 FROM project_members pm
      WHERE pm.container_id = arrivals.container_id AND pm.user_id = ${user.id}
    )
    OR (
      shareables.owner_user_id = ${user.id}
      AND NOT ${workspaceAccessRevokedSql(sql.ref('shareables.workspace_id'), user.id)}
    )
  )`
}

async function readProjectShareRows(
  { db, user, scope, rules, now }: FeedContext,
  cursor: FeedCursor | undefined,
  limit: number,
) {
  const projectId = scope.kind === 'project' ? scope.project.projectId : null
  const id = sql<string>`('share:' || arrivals.container_id || ':' || arrivals.shareable_id)`
  return await db
    .selectFrom('project_arrivals as arrivals')
    .innerJoin(feedShareables(db, scope, now), (join) =>
      join
        .onRef('shareables.id', '=', 'arrivals.shareable_id')
        .onRef('shareables.container_id', '=', 'arrivals.container_id'),
    )
    .innerJoin(
      'artifact_containers as projectContainers',
      'projectContainers.id',
      'arrivals.container_id',
    )
    .leftJoin('users as actors', 'actors.id', 'arrivals.actor_user_id')
    .select([
      id.as('id'),
      sql<'project_shared'>`'project_shared'`.as('type'),
      'arrivals.shareable_id as shareableId',
      displayTitleSql('shareables').as('shareableTitle'),
      'arrivals.actor_user_id as actorId',
      'actors.name as actorName',
      sql<number | null>`NULL`.as('versionNumber'),
      sql<string | null>`NULL`.as('commentBody'),
      'arrivals.arrived_at as createdAt',
      'shareables.container_id as containerId',
      'projectContainers.name as containerName',
      'projectContainers.kind as containerKind',
      'projectContainers.owner_user_id as containerOwnerId',
    ])
    .where('arrivals.actor_user_id', 'is not', null)
    .$if(projectId !== null, (query) =>
      query.where('arrivals.container_id', '=', projectId),
    )
    .$if(rules.concernsViewer, (query) =>
      query
        .where('arrivals.actor_user_id', '<>', user.id)
        .where(projectShareConcernsViewerSql(user)),
    )
    .$if(cursor !== undefined, (query) =>
      query.where((eb) =>
        eb.or([
          eb('arrivals.arrived_at', '<', cursor!.createdAt),
          eb.and([
            eb('arrivals.arrived_at', '=', cursor!.createdAt),
            eb(id, '<', cursor!.id),
          ]),
        ]),
      ),
    )
    .orderBy('arrivals.arrived_at', 'desc')
    .orderBy(id, 'desc')
    .limit(limit)
    .execute()
}

const notSharedLaterSql = sql<boolean>`NOT EXISTS (
  SELECT 1 FROM project_arrivals pa
  WHERE pa.container_id = shareables.container_id
    AND pa.shareable_id = shareables.id
    AND pa.actor_user_id IS NOT NULL
)`

async function readActivityRows(
  { db, user, scope, rules, now }: FeedContext,
  cursor: FeedCursor | undefined,
  limit: number,
) {
  return await db
    .selectFrom('activities')
    .innerJoin(
      feedShareables(db, scope, now),
      'shareables.id',
      'activities.shareable_id',
    )
    .leftJoin(
      'artifact_containers as projectContainers',
      'projectContainers.id',
      'shareables.container_id',
    )
    .leftJoin('users as actors', 'actors.id', 'activities.actor_user_id')
    .leftJoin(
      'comment_messages',
      'comment_messages.id',
      'activities.subject_id',
    )
    .leftJoin(
      'versions as subject_versions',
      'subject_versions.id',
      'activities.subject_id',
    )
    .select([
      'activities.id as id',
      'activities.type as type',
      'activities.shareable_id as shareableId',
      displayTitleSql('shareables').as('shareableTitle'),
      'activities.actor_user_id as actorId',
      'actors.name as actorName',
      'subject_versions.number as versionNumber',
      'comment_messages.body as commentBody',
      'activities.created_at as createdAt',
      'shareables.container_id as containerId',
      'projectContainers.name as containerName',
      'projectContainers.kind as containerKind',
      'projectContainers.owner_user_id as containerOwnerId',
    ])
    .where('activities.type', 'in', FEED_ACTIVITY_TYPES)
    .$narrowType<{ type: FeedActivityType; shareableId: string }>()
    .where((eb) =>
      eb.or([
        eb('activities.type', '<>', 'artifact_created'),
        notSharedLaterSql,
      ]),
    )
    .where((eb) =>
      eb.or([
        eb('activities.type', '<>', 'comment_posted'),
        eb('comment_messages.id', 'is not', null),
      ]),
    )
    .where((eb) =>
      eb.or([
        eb('activities.type', '<>', 'version_published'),
        eb.and([
          eb('subject_versions.id', 'is not', null),
          eb('subject_versions.created_by_publisher_client_id', 'is', null),
          visibleVersionSql(user.id, 'subject_versions'),
        ]),
      ]),
    )
    .where((eb) =>
      eb.or([
        eb('activities.type', '<>', 'artifact_viewed'),
        eb('activities.actor_user_id', 'is', null),
        eb(
          'activities.actor_user_id',
          '<>',
          eb.ref('shareables.owner_user_id'),
        ),
      ]),
    )
    .$if(rules.concernsViewer, (query) =>
      query
        .where(mineScopeSql(user))
        .where((eb) =>
          eb.or([
            eb.and([
              eb('activities.type', '=', 'artifact_created'),
              eb('activities.actor_user_id', '<>', user.id),
              eb.exists(
                sql`(select 1 from project_members pm where pm.container_id = shareables.container_id and pm.user_id = ${user.id})`,
              ),
            ]),
            eb.and([
              eb('shareables.owner_user_id', '=', user.id),
              sql<boolean>`NOT ${workspaceAccessRevokedSql(
                sql.ref('shareables.workspace_id'),
                user.id,
              )}`,
              eb.or([
                eb('activities.actor_user_id', 'is', null),
                eb('activities.actor_user_id', '<>', user.id),
              ]),
            ]),
            eb.and([
              eb.exists(
                sql`(select 1 from shareable_viewer_recency svr where svr.shareable_id = activities.shareable_id and svr.viewer_user_id = ${user.id})`,
              ),
              eb('activities.type', 'in', [
                'version_published',
                'comment_posted',
              ]),
              eb('activities.actor_user_id', '<>', user.id),
            ]),
          ]),
        ),
    )
    .$if(cursor !== undefined, (query) =>
      query.where((eb) =>
        eb.or([
          eb('activities.created_at', '<', cursor!.createdAt),
          eb.and([
            eb('activities.created_at', '=', cursor!.createdAt),
            eb('activities.id', '<', cursor!.id),
          ]),
        ]),
      ),
    )
    .orderBy('activities.created_at', 'desc')
    .orderBy('activities.id', 'desc')
    .limit(limit)
    .execute()
}

type ViewCount = {
  unique: number
  anonymous: number
  files?: number
  top?: { shareableId: string; title: string; count: number }[]
}
type VersionRun = { start: number; end: number; authors: Set<string> }
type CommentRun = { count: number; body: string }

type BatchAggregates = {
  views: Map<string, ViewCount>
  versions: Map<string, VersionRun | null>
  comments: Map<string, CommentRun>
  adds: Map<string, number>
}

function feedKeys(
  row: Pick<
    FeedBatchRow,
    'type' | 'shareableId' | 'actorId' | 'containerId' | 'createdAt'
  >,
  { rules, timeZone }: Pick<FeedContext, 'rules' | 'timeZone'>,
) {
  const dayKey = localDayKeyFromTimezone(row.createdAt, timeZone)
  return {
    dayKey,
    view:
      row.type === 'artifact_viewed'
        ? rules.viewDigest
          ? dayKey
          : `${row.shareableId}:${dayKey}`
        : null,
    version:
      row.type === 'version_published' ? `${row.shareableId}:${dayKey}` : null,
    comment:
      row.type === 'comment_posted' && row.actorId
        ? `${row.actorId}:${row.shareableId}:${dayKey}`
        : null,
    add:
      (row.type === 'artifact_created' || row.type === 'project_shared') &&
      row.actorId &&
      row.containerId
        ? `${row.type}:${row.actorId}:${row.containerId}:${dayKey}`
        : null,
  }
}

function representatives(
  batch: FeedBatchRow[],
  keyOf: (row: FeedBatchRow) => string | null,
): FeedBatchRow[] {
  const byKey = new Map<string, FeedBatchRow>()
  for (const row of batch) {
    const key = keyOf(row)
    if (key !== null) byKey.set(key, row)
  }
  return Array.from(byKey.values())
}

async function readBatchAggregates(
  context: FeedContext,
  batch: FeedBatchRow[],
): Promise<BatchAggregates> {
  const keys = (row: FeedBatchRow) => feedKeys(row, context)
  const viewRows = representatives(batch, (row) => keys(row).view)
  const versionRows = context.rules.foldsRuns
    ? representatives(batch, (row) => keys(row).version)
    : []
  const commentRows = representatives(batch, (row) => keys(row).comment)
  const addRows = context.rules.foldsRuns
    ? representatives(batch, (row) => keys(row).add)
    : []
  return {
    views: context.rules.viewDigest
      ? digestViewCounts(await readOwnedViewEvents(context, viewRows))
      : await countViewsPerArtifact(context, viewRows),
    versions: versionRuns(
      await readVersionRunCandidates(context, versionRows),
      context.timeZone,
    ),
    comments: commentRuns(
      await readCommentRunCandidates(context, commentRows),
      context.timeZone,
    ),
    adds: addRuns(
      await readAddRunCandidates(context, addRows),
      context.timeZone,
    ),
  }
}

function chunks<T>(items: T[], size: number): T[][] {
  const out: T[][] = []
  for (let offset = 0; offset < items.length; offset += size)
    out.push(items.slice(offset, offset + size))
  return out
}

function dayWindow(createdAt: string, timeZone: string) {
  const day = localDayKeyFromTimezone(createdAt, timeZone)
  return { day, ...timezoneDayUtcRange(day, timeZone) }
}

function dayCaseSql(rows: FeedBatchRow[], timeZone: string) {
  return sql<string>`case ${sql.join(
    rows.map((row) => {
      const { day, start, end } = dayWindow(row.createdAt, timeZone)
      return sql`when activities.created_at >= ${start} and activities.created_at < ${end} then ${day}`
    }),
    sql` `,
  )} end`
}

function anyDayWindowSql(
  rows: FeedBatchRow[],
  timeZone: string,
  condition: (
    row: FeedBatchRow,
    window: { start: string; end: string },
  ) => RawBuilder<unknown>,
) {
  return sql<boolean>`(${sql.join(
    rows.map((row) => condition(row, dayWindow(row.createdAt, timeZone))),
    sql` or `,
  )})`
}

async function readOwnedViewEvents(
  { db, user, timeZone, now }: FeedContext,
  viewRows: FeedBatchRow[],
) {
  const out = []
  for (const keyChunk of chunks(viewRows, VIEW_DIGEST_KEY_CHUNK_SIZE)) {
    const countRows = await db
      .selectFrom('activities')
      .innerJoin(
        feedShareables(db, workspaceScope(user), now),
        'shareables.id',
        'activities.shareable_id',
      )
      .select([
        'activities.shareable_id as shareableId',
        'shareables.owner_user_id as ownerId',
        displayTitleSql('shareables').as('title'),
        dayCaseSql(keyChunk, timeZone).as('day'),
        'activities.actor_user_id as actorId',
      ])
      .where('activities.type', '=', 'artifact_viewed')
      .$narrowType<{ shareableId: string }>()
      .where('shareables.owner_user_id', '=', user.id)
      .where(
        sql<boolean>`NOT ${workspaceAccessRevokedSql(
          sql.ref('shareables.workspace_id'),
          user.id,
        )}`,
      )
      .where((eb) =>
        eb.or([
          eb('activities.actor_user_id', 'is', null),
          eb('activities.actor_user_id', '<>', user.id),
        ]),
      )
      .where(
        anyDayWindowSql(
          keyChunk,
          timeZone,
          (_row, { start, end }) =>
            sql`activities.created_at >= ${start} and activities.created_at < ${end}`,
        ),
      )
      .execute()
    out.push(...countRows)
  }
  return out
}

export function digestViewCounts(
  events: ReadonlyArray<{
    shareableId: string
    ownerId: string
    title: string
    day: string
    actorId: string | null
  }>,
): Map<string, ViewCount> {
  const perFile = new Map<
    string,
    {
      day: string
      title: string
      actors: Set<string>
      anonymous: number
      shareableId: string
      count: number
    }
  >()
  for (const event of events) {
    const key = `${event.shareableId}:${event.day}`
    const item = perFile.get(key) ?? {
      day: event.day,
      title: event.title,
      actors: new Set<string>(),
      anonymous: 0,
      shareableId: event.shareableId,
      count: 0,
    }
    item.count += 1
    if (event.actorId && event.actorId !== event.ownerId)
      item.actors.add(event.actorId)
    else item.anonymous += 1
    perFile.set(key, item)
  }
  const counts = new Map<string, ViewCount>()
  const actorsByDay = new Map<string, Set<string>>()
  for (const item of perFile.values()) {
    const previous = counts.get(item.day)
    const actors = actorsByDay.get(item.day) ?? new Set<string>()
    for (const actor of item.actors) actors.add(actor)
    actorsByDay.set(item.day, actors)
    counts.set(item.day, {
      unique: actors.size,
      anonymous: (previous?.anonymous ?? 0) + item.anonymous,
      files: (previous?.files ?? 0) + 1,
      top: [
        ...(previous?.top ?? []),
        { shareableId: item.shareableId, title: item.title, count: item.count },
      ]
        .sort(
          (a, b) =>
            b.count - a.count || a.shareableId.localeCompare(b.shareableId),
        )
        .slice(0, 3),
    })
  }
  return counts
}

async function countViewsPerArtifact(
  { db, scope, timeZone, now }: FeedContext,
  viewRows: FeedBatchRow[],
): Promise<Map<string, ViewCount>> {
  const counts = new Map<string, ViewCount>()
  for (const keyChunk of chunks(viewRows, RECOUNT_KEY_CHUNK_SIZE)) {
    const countRows = await db
      .selectFrom('activities')
      .innerJoin(
        feedShareables(db, scope, now),
        'shareables.id',
        'activities.shareable_id',
      )
      .select([
        'activities.shareable_id as shareableId',
        dayCaseSql(keyChunk, timeZone).as('day'),
        sql<number>`count(distinct case when activities.actor_user_id is not null and activities.actor_user_id <> shareables.owner_user_id then activities.actor_user_id end)`.as(
          'unique',
        ),
        sql<number>`sum(case when activities.actor_user_id is null then 1 else 0 end)`.as(
          'anonymous',
        ),
      ])
      .where(fileActivityOfType('artifact_viewed'))
      .where(
        anyDayWindowSql(
          keyChunk,
          timeZone,
          (row, { start, end }) =>
            sql`activities.shareable_id = ${row.shareableId} and activities.created_at >= ${start} and activities.created_at < ${end}`,
        ),
      )
      .groupBy([sql`activities.shareable_id`, dayCaseSql(keyChunk, timeZone)])
      .execute()
    for (const count of countRows)
      counts.set(`${count.shareableId}:${count.day}`, {
        unique: Number(count.unique),
        anonymous: Number(count.anonymous),
      })
  }
  return counts
}

async function readVersionRunCandidates(
  { db, user, timeZone, now }: FeedContext,
  versionRows: FeedBatchRow[],
) {
  const candidates = []
  for (const keyChunk of chunks(versionRows, VERSION_RECOUNT_KEY_CHUNK_SIZE)) {
    const chunk = await db
      .selectFrom('activities')
      .innerJoin(
        feedShareables(db, workspaceScope(user), now),
        'shareables.id',
        'activities.shareable_id',
      )
      .innerJoin('versions', 'versions.id', 'activities.subject_id')
      .select([
        'activities.shareable_id as shareableId',
        'activities.actor_user_id as actorId',
        'activities.created_at as createdAt',
        'versions.number as versionNumber',
      ])
      .where(fileActivityOfType('version_published'))
      .$narrowType<{ shareableId: string }>()
      .where('versions.created_by_publisher_client_id', 'is', null)
      .where(visibleVersionSql(user.id))
      .where('shareables.owner_user_id', '<>', user.id)
      .where((eb) =>
        eb.exists(
          sql`(select 1 from shareable_viewer_recency svr where svr.shareable_id = activities.shareable_id and svr.viewer_user_id = ${user.id})`,
        ),
      )
      .where('activities.actor_user_id', '<>', user.id)
      .where(
        anyDayWindowSql(
          keyChunk,
          timeZone,
          (row, { start, end }) =>
            sql`activities.shareable_id = ${row.shareableId} and activities.created_at >= ${start} and activities.created_at < ${end}`,
        ),
      )
      .execute()
    candidates.push(...chunk)
  }
  return candidates
}

export function versionRuns(
  candidates: ReadonlyArray<{
    shareableId: string
    actorId: string | null
    createdAt: string
    versionNumber: number | null
  }>,
  timeZone: string,
): Map<string, VersionRun | null> {
  const runs = new Map<string, VersionRun | null>()
  const counts = new Map<string, number>()
  for (const row of candidates) {
    const key = `${row.shareableId}:${localDayKeyFromTimezone(row.createdAt, timeZone)}`
    counts.set(key, (counts.get(key) ?? 0) + 1)
    const version = Number(row.versionNumber)
    const run = runs.get(key)
    if (!run)
      runs.set(key, {
        start: version,
        end: version,
        authors: new Set(row.actorId ? [row.actorId] : []),
      })
    else {
      run.start = Math.min(run.start, version)
      run.end = Math.max(run.end, version)
      if (row.actorId) run.authors.add(row.actorId)
    }
  }
  for (const [key, run] of runs) {
    const count = counts.get(key) ?? 0
    if (run && (count < 2 || run.end - run.start + 1 !== count))
      runs.set(key, null)
  }
  return runs
}

async function readCommentRunCandidates(
  { db, timeZone }: FeedContext,
  commentRows: FeedBatchRow[],
) {
  const candidates = []
  for (const keyChunk of chunks(commentRows, COMMENT_RECOUNT_KEY_CHUNK_SIZE)) {
    const chunk = await db
      .selectFrom('activities')
      .innerJoin(
        'comment_messages',
        'comment_messages.id',
        'activities.subject_id',
      )
      .select([
        'activities.actor_user_id as actorId',
        'activities.shareable_id as shareableId',
        'activities.created_at as createdAt',
        'activities.id as id',
        'comment_messages.body as body',
      ])
      .where(fileActivityOfType('comment_posted'))
      .$narrowType<{ shareableId: string }>()
      .where(
        anyDayWindowSql(
          keyChunk,
          timeZone,
          (row, { start, end }) =>
            sql`activities.actor_user_id = ${row.actorId} and activities.shareable_id = ${row.shareableId} and activities.created_at >= ${start} and activities.created_at < ${end}`,
        ),
      )
      .orderBy('activities.created_at', 'desc')
      .orderBy('activities.id', 'desc')
      .execute()
    candidates.push(...chunk)
  }
  return candidates
}

function commentRuns(
  candidates: ReadonlyArray<{
    actorId: string | null
    shareableId: string
    createdAt: string
    body: string
  }>,
  timeZone: string,
): Map<string, CommentRun> {
  const runs = new Map<string, CommentRun>()
  for (const candidate of candidates) {
    const key = `${candidate.actorId}:${candidate.shareableId}:${localDayKeyFromTimezone(candidate.createdAt, timeZone)}`
    const run = runs.get(key)
    if (run) run.count += 1
    else runs.set(key, { count: 1, body: candidate.body })
  }
  return runs
}

async function readAddRunCandidates(
  { db, user, scope, timeZone, now }: FeedContext,
  addRows: FeedBatchRow[],
) {
  const candidates = []
  const added = addRows.filter((row) => row.type === 'artifact_created')
  const shared = addRows.filter((row) => row.type === 'project_shared')
  for (const keyChunk of chunks(shared, ADD_RECOUNT_KEY_CHUNK_SIZE)) {
    const chunk = await db
      .selectFrom('project_arrivals as arrivals')
      .innerJoin(feedShareables(db, scope, now), (join) =>
        join
          .onRef('shareables.id', '=', 'arrivals.shareable_id')
          .onRef('shareables.container_id', '=', 'arrivals.container_id'),
      )
      .select([
        sql<'project_shared'>`'project_shared'`.as('type'),
        'arrivals.actor_user_id as actorId',
        'arrivals.container_id as containerId',
        'arrivals.arrived_at as createdAt',
      ])
      .where('arrivals.actor_user_id', '<>', user.id)
      .where(projectShareConcernsViewerSql(user))
      .where(
        anyDayWindowSql(
          keyChunk,
          timeZone,
          (row, { start, end }) =>
            sql`arrivals.actor_user_id=${row.actorId} and arrivals.container_id=${row.containerId} and arrivals.arrived_at >= ${start} and arrivals.arrived_at < ${end}`,
        ),
      )
      .execute()
    candidates.push(...chunk)
  }
  for (const keyChunk of chunks(added, ADD_RECOUNT_KEY_CHUNK_SIZE)) {
    const chunk = await db
      .selectFrom('activities')
      .innerJoin(
        feedShareables(db, scope, now),
        'shareables.id',
        'activities.shareable_id',
      )
      .select([
        sql<'artifact_created'>`'artifact_created'`.as('type'),
        'activities.actor_user_id as actorId',
        'shareables.container_id as containerId',
        'activities.created_at as createdAt',
      ])
      .where('activities.type', '=', 'artifact_created')
      .where(notSharedLaterSql)
      .where('activities.actor_user_id', 'is not', null)
      .where('activities.actor_user_id', '<>', user.id)
      .where(mineScopeSql(user))
      .where(
        anyDayWindowSql(
          keyChunk,
          timeZone,
          (row, { start, end }) =>
            sql`activities.actor_user_id=${row.actorId} and shareables.container_id=${row.containerId} and activities.created_at >= ${start} and activities.created_at < ${end}`,
        ),
      )
      .execute()
    candidates.push(...chunk)
  }
  return candidates
}

function addRuns(
  candidates: ReadonlyArray<{
    type: 'artifact_created' | 'project_shared'
    actorId: string | null
    containerId: string | null
    createdAt: string
  }>,
  timeZone: string,
): Map<string, number> {
  const runs = new Map<string, number>()
  for (const candidate of candidates) {
    const key = `${candidate.type}:${candidate.actorId}:${candidate.containerId}:${localDayKeyFromTimezone(candidate.createdAt, timeZone)}`
    runs.set(key, (runs.get(key) ?? 0) + 1)
  }
  return runs
}

function toFeedRow(
  context: FeedContext,
  row: FeedBatchRow,
  aggregates: BatchAggregates,
): FeedEventRow {
  const keys = feedKeys(row, context)
  const view = keys.view ? aggregates.views.get(keys.view) : undefined
  const version = keys.version ? aggregates.versions.get(keys.version) : null
  const comment = keys.comment ? aggregates.comments.get(keys.comment) : null
  const commentRun = comment && comment.count >= 2 ? comment : null
  const addCount = keys.add ? (aggregates.adds.get(keys.add) ?? 0) : 0
  const { containerOwnerId, ...rowWithoutOwner } = row
  return {
    ...rowWithoutOwner,
    dayKey: keys.dayKey,
    isViewerInbox:
      row.containerKind === 'inbox' && containerOwnerId === context.user.id,
    viewUniqueCount: keys.view ? (view?.unique ?? 0) : null,
    anonymousViewCount: keys.view ? (view?.anonymous ?? 0) : null,
    viewedFileCount:
      keys.view && context.rules.viewDigest ? (view?.files ?? 0) : null,
    viewTopItems:
      keys.view && context.rules.viewDigest ? (view?.top ?? []) : null,
    commentCount: commentRun?.count ?? null,
    commentBody: commentRun ? commentRun.body : row.commentBody,
    versionStart: version?.start ?? null,
    versionEnd: version?.end ?? null,
    versionAuthorCount: version?.authors.size ?? null,
    addCount: addCount >= 2 ? addCount : null,
  }
}

function isFoldedIntoEarlierRow(
  rows: ReadonlyArray<FeedEventRow>,
  row: FeedEventRow,
  rules: FeedSliceRules,
): boolean {
  const sameDay = (r: FeedEventRow) => r.dayKey === row.dayKey
  if (row.type === 'artifact_viewed')
    return rows.some(
      (r) =>
        r.type === row.type &&
        (rules.viewDigest || r.shareableId === row.shareableId) &&
        sameDay(r),
    )
  if (row.versionStart !== null)
    return rows.some(
      (r) =>
        r.type === row.type && r.shareableId === row.shareableId && sameDay(r),
    )
  if (row.commentCount !== null)
    return rows.some(
      (r) =>
        r.type === row.type &&
        r.actorId === row.actorId &&
        r.shareableId === row.shareableId &&
        sameDay(r),
    )
  if (row.addCount != null)
    return rows.some(
      (r) =>
        r.addCount != null &&
        r.type === row.type &&
        r.actorId === row.actorId &&
        r.containerId === row.containerId &&
        sameDay(r),
    )
  return false
}

export async function listProjectViewRanking(
  db: EventDb,
  { project, now }: { project: ProjectAccess; now: string },
) {
  return await db
    .selectFrom('activities')
    .innerJoin(
      visibleFiles(db, { kind: 'project', project }, now)
        .selectAll()
        .as('shareables'),
      'shareables.id',
      'activities.shareable_id',
    )
    .select([
      'shareables.id as shareableId',
      'shareables.name',
      'shareables.derived_title as derivedTitle',
      'shareables.title_override as titleOverride',
      'shareables.artifact_kind as artifactKind',
      sql<number>`count(*)`.as('viewCount'),
    ])
    .where(fileActivityOfType('artifact_viewed'))
    .where(
      'activities.created_at',
      '>=',
      // 格納形式 (ISO 8601 T 区切り + Z) と同じ書式で比較する。datetime() の
      // 空白区切りだと 10 文字目 'T' > ' ' で窓が最大 1 日広がる
      sql<string>`strftime('%Y-%m-%dT%H:%M:%fZ', ${now}, '-30 days')`,
    )
    .groupBy([
      'shareables.id',
      'shareables.name',
      'shareables.derived_title',
      'shareables.title_override',
      'shareables.artifact_kind',
    ])
    .orderBy('viewCount', 'desc')
    .orderBy('shareables.id', 'asc')
    .limit(5)
    .execute()
}

export function artifactCreatedEventQuery(
  db: EventDb,
  { versionId }: { versionId: string },
) {
  return db
    .insertInto('activities')
    .columns([
      'id',
      'workspace_id',
      'type',
      'shareable_id',
      'actor_user_id',
      'subject_id',
      'created_at',
    ])
    .expression(
      db
        .selectFrom('versions')
        .innerJoin('shareables', 'shareables.id', 'versions.shareable_id')
        .select([
          sql`${nanoid()}`.as('id'),
          sql`shareables.workspace_id`.as('workspace_id'),
          sql`'artifact_created'`.as('type'),
          sql`versions.shareable_id`.as('shareable_id'),
          sql`versions.created_by_id`.as('actor_user_id'),
          sql`versions.id`.as('subject_id'),
          sql`versions.published_at`.as('created_at'),
        ])
        .where('versions.id', '=', versionId)
        .where('versions.status', '=', 'published')
        .where('versions.published_at', 'is not', null),
    )
    .onConflict((oc) => oc.doNothing())
}
export function versionPublishedEventQuery(
  db: EventDb,
  { versionId }: { versionId: string },
) {
  return db
    .insertInto('activities')
    .columns([
      'id',
      'workspace_id',
      'type',
      'shareable_id',
      'actor_user_id',
      'subject_id',
      'created_at',
    ])
    .expression(
      db
        .selectFrom('versions')
        .innerJoin('shareables', 'shareables.id', 'versions.shareable_id')
        .select([
          sql`${nanoid()}`.as('id'),
          sql`shareables.workspace_id`.as('workspace_id'),
          sql`'version_published'`.as('type'),
          sql`versions.shareable_id`.as('shareable_id'),
          sql`versions.created_by_id`.as('actor_user_id'),
          sql`versions.id`.as('subject_id'),
          sql`versions.published_at`.as('created_at'),
        ])
        .where('versions.id', '=', versionId)
        .where('versions.status', '=', 'published')
        .where('versions.created_by_publisher_client_id', 'is', null)
        .where('versions.published_at', 'is not', null),
    )
    .onConflict((oc) => oc.doNothing())
}
export function commentPostedEventQuery(
  db: EventDb,
  args: {
    messageId: string
    shareableId: string
    actorUserId: string
    createdAt: string
  },
) {
  return db
    .insertInto('activities')
    .columns([
      'id',
      'workspace_id',
      'type',
      'shareable_id',
      'actor_user_id',
      'subject_id',
      'created_at',
    ])
    .expression(
      db
        .selectFrom('shareables')
        .select([
          sql`${nanoid()}`.as('id'),
          sql`workspace_id`.as('workspace_id'),
          sql`'comment_posted'`.as('type'),
          sql`id`.as('shareable_id'),
          sql`${args.actorUserId}`.as('actor_user_id'),
          sql`${args.messageId}`.as('subject_id'),
          sql`${args.createdAt}`.as('created_at'),
        ])
        .where('id', '=', args.shareableId),
    )
    .onConflict((oc) => oc.doNothing())
}
export function artifactViewedEventQuery(
  db: EventDb,
  args: { shareableId: string; actorUserId: string | null; viewedAt: string },
) {
  return db
    .insertInto('activities')
    .columns([
      'id',
      'workspace_id',
      'type',
      'shareable_id',
      'actor_user_id',
      'subject_id',
      'created_at',
    ])
    .expression(
      db
        .selectFrom('shareables')
        .select([
          sql`${nanoid()}`.as('id'),
          sql`workspace_id`.as('workspace_id'),
          sql`'artifact_viewed'`.as('type'),
          sql`id`.as('shareable_id'),
          sql`${args.actorUserId}`.as('actor_user_id'),
          sql`NULL`.as('subject_id'),
          sql`${args.viewedAt}`.as('created_at'),
        ])
        .where('id', '=', args.shareableId),
    )
}

export function projectSharedEventQuery(
  db: EventDb,
  args: { shareableId: string; actorUserId: string },
) {
  return db
    .updateTable('project_arrivals')
    .set({ actor_user_id: args.actorUserId })
    .where('shareable_id', '=', args.shareableId)
    .where('actor_user_id', 'is', null)
    .where(({ exists }) =>
      exists(
        visibleFiles(db, { kind: 'projectChannel' }, nowIso())
          .select('shareables.id')
          .where(
            sql<boolean>`shareables.id = project_arrivals.shareable_id AND shareables.container_id = project_arrivals.container_id AND project_arrivals.arrived_at > shareables.created_at`,
          ),
      ),
    )
}

export function visibilityChangedEvent(
  db: EventDb,
  args: {
    actorUserId: string
    to: Visibility | RawBuilder<Visibility>
    changedAt: string
    predicate: RawBuilder<boolean>
  },
) {
  const eventId = nanoid()
  const changed = db
    .selectFrom('shareables')
    .where(args.predicate)
    .where(sql<boolean>`visibility <> ${args.to}`)
  const query = db
    .insertInto('activities')
    .columns([
      'id',
      'workspace_id',
      'type',
      'shareable_id',
      'actor_user_id',
      'subject_type',
      'subject_id',
      'payload',
      'created_at',
    ])
    .expression(
      changed
        .select([
          sql<string>`${eventId}`.as('id'),
          sql<string>`workspace_id`.as('workspace_id'),
          sql<string>`'visibility_changed'`.as('type'),
          sql<string | null>`id`.as('shareable_id'),
          sql<string>`${args.actorUserId}`.as('actor_user_id'),
          sql<string | null>`NULL`.as('subject_type'),
          sql<string>`${nanoid()}`.as('subject_id'),
          sql<string>`json_object('from', visibility, 'to', ${args.to})`.as(
            'payload',
          ),
          sql<string>`${args.changedAt}`.as('created_at'),
        ])
        .unionAll(
          changed
            .where('artifact_kind', '=', 'skill')
            .select([
              sql<string>`${nanoid()}`.as('id'),
              sql<string>`workspace_id`.as('workspace_id'),
              sql<string>`'skill.visibility.change'`.as('type'),
              sql<string | null>`NULL`.as('shareable_id'),
              sql<string>`${args.actorUserId}`.as('actor_user_id'),
              sql<string | null>`'shareable'`.as('subject_type'),
              sql<string>`id`.as('subject_id'),
              sql<string>`json_object('name', (SELECT name FROM skill_versions WHERE version_id = shareables.current_version_id), 'from', visibility, 'to', ${args.to})`.as(
                'payload',
              ),
              sql<string>`${args.changedAt}`.as('created_at'),
            ]),
        ),
    )
  return { query, eventId }
}

export function visibilityChangePredicate(
  ...conditions: ReadonlyArray<RawBuilder<boolean>>
): RawBuilder<boolean> {
  if (conditions.length === 0) {
    throw new Error('visibility change predicate requires a condition')
  }
  return sql<boolean>`(${sql.join(conditions, sql` AND `)})`
}
export function pruneRetainedEventsQuery(
  db: EventDb,
  { now, limit }: { now: Date; limit: number },
) {
  return db.deleteFrom('activities').where(
    'id',
    'in',
    db
      .selectFrom('activities')
      .select('id')
      .where((eb) =>
        eb.or(
          RETAINED_ACTIVITY_TYPES.map(({ type, days }) =>
            eb.and([
              eb('type', '=', type),
              eb(
                'created_at',
                '<',
                new Date(now.getTime() - days * 86_400_000).toISOString(),
              ),
            ]),
          ),
        ),
      )
      .limit(limit),
  )
}
