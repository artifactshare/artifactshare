import { sql, type Kysely } from 'kysely'
import type { DB } from '~/types/db'
import { visibleShareables, type ProjectAccess } from '~/modules/access'
import { nowIso } from '~/lib/datetime'
import {
  findProjectPage,
  getProjectShareRoleForEmail,
  type ShareableViewer,
} from './projects.server'

type ProjectPinsDb = Kysely<DB>

export async function listProjectPins(
  db: ProjectPinsDb,
  project: ProjectAccess,
  now: string,
) {
  const rows = await db
    .selectFrom('project_pins')
    .innerJoin(
      visibleShareables(db, { kind: 'project', project }, now)
        .selectAll()
        .as('shareables'),
      'shareables.id',
      'project_pins.shareable_id',
    )
    .leftJoin('versions as latest', (join) =>
      join.on(
        'latest.id',
        '=',
        sql`(select v2.id from versions v2 where v2.shareable_id = shareables.id and v2.status = 'published' and v2.created_by_publisher_client_id is null order by v2.number desc, v2.id desc limit 1)`,
      ),
    )
    .leftJoin('versions as newest', (join) =>
      join.on(
        'newest.id',
        '=',
        sql`(select v2.id from versions v2 where v2.shareable_id = shareables.id and v2.status = 'published' order by v2.number desc, v2.id desc limit 1)`,
      ),
    )
    .leftJoin(
      'users as latestAuthors',
      'latestAuthors.id',
      'latest.created_by_id',
    )
    .select([
      'shareables.id as shareableId',
      'shareables.name',
      'shareables.derived_title as derivedTitle',
      'shareables.title_override as titleOverride',
      'shareables.artifact_kind as artifactKind',
      sql<number>`coalesce(latest.number, 0)`.as('latestVersionNumber'),
      'latest.published_at as latestPublishedAt',
      sql<
        string | null
      >`case when newest.number > coalesce(latest.number, 0) then newest.published_at else null end`.as(
        'dataUpdatedAt',
      ),
      'latestAuthors.name as latestAuthorName',
      'latestAuthors.email as latestAuthorEmail',
      'latestAuthors.image as latestAuthorImage',
      'project_pins.created_at as createdAt',
    ])
    .where('project_pins.container_id', '=', project.projectId)
    .orderBy('project_pins.created_at', 'asc')
    .orderBy('shareables.id', 'asc')
    .execute()
  return rows
}

export type PinShareableResult = 'added' | 'already-existed' | 'not-added'

export async function pinShareable(
  db: ProjectPinsDb,
  input: { containerId: string; shareableId: string; userId: string },
): Promise<PinShareableResult> {
  const inserted = await db
    .insertInto('project_pins')
    .columns([
      'container_id',
      'shareable_id',
      'pinned_by_user_id',
      'created_at',
    ])
    .expression(
      db
        .selectFrom('shareables')
        .select([
          sql`${input.containerId}`.as('container_id'),
          sql`${input.shareableId}`.as('shareable_id'),
          sql`${input.userId}`.as('pinned_by_user_id'),
          sql`strftime('%Y-%m-%dT%H:%M:%fZ', 'now')`.as('created_at'),
        ])
        .where('shareables.id', '=', input.shareableId)
        .where('shareables.container_id', '=', input.containerId)
        .where(
          sql<boolean>`(select count(*) from project_pins where container_id = ${input.containerId}) < 20`,
        ),
    )
    .onConflict((oc) => oc.doNothing())
    .executeTakeFirst()
  if (Number(inserted.numInsertedOrUpdatedRows ?? 0n) > 0) return 'added'
  const existing = await db
    .selectFrom('project_pins')
    .select('shareable_id')
    .where('container_id', '=', input.containerId)
    .where('shareable_id', '=', input.shareableId)
    .executeTakeFirst()
  return existing ? 'already-existed' : 'not-added'
}

export async function unpinShareable(
  db: ProjectPinsDb,
  input: { containerId: string; shareableId: string },
) {
  await db
    .deleteFrom('project_pins')
    .where('container_id', '=', input.containerId)
    .where('shareable_id', '=', input.shareableId)
    .execute()
}

export type SetProjectPinResult =
  | 'ok'
  | 'not-found'
  | 'forbidden'
  | 'limit-reached'

export async function setProjectPin(
  db: ProjectPinsDb,
  viewer: ShareableViewer & { workspaceId: string },
  input: { projectId: string; shareableId: string; pinned: boolean },
): Promise<SetProjectPinResult> {
  const page = await findProjectPage(db, viewer, input.projectId)
  if (!page) return 'not-found'
  if (page.kind === 'member') {
    if (page.project.archivedAt) return 'forbidden'
  } else {
    const role = await getProjectShareRoleForEmail(
      db,
      input.projectId,
      viewer.email,
    )
    if (role !== 'contributor' && role !== 'manager') return 'forbidden'
  }
  const target = await visibleShareables(
    db,
    { kind: 'project', project: page.access },
    nowIso(),
  )
    .select('shareables.id')
    .where('shareables.id', '=', input.shareableId)
    .executeTakeFirst()
  if (!target) return 'not-found'
  if (!input.pinned) {
    await unpinShareable(db, {
      containerId: input.projectId,
      shareableId: input.shareableId,
    })
    return 'ok'
  }
  const result = await pinShareable(db, {
    containerId: input.projectId,
    shareableId: input.shareableId,
    userId: viewer.id,
  })
  return result === 'not-added' ? 'limit-reached' : 'ok'
}
