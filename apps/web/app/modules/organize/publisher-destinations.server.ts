import { type Kysely, sql } from 'kysely'
import { nanoid } from 'nanoid'
import { nowIso } from '~/lib/datetime'
import { runD1Batch } from '~/lib/d1-batch.server'
import {
  clientsOfSameAppSql,
  type PublisherAuthority,
  projectPlacementSql,
  publisherArtifacts,
  publisherDestinationSql,
  publisherShareableArtifactSql,
} from '~/modules/access'
import { isLinkPublicationError } from '~/modules/sharing'
import {
  projectSharedEventQuery,
  visibilityChangedEvent,
} from '~/services/events.server'
import { scheduleWorkspaceSearch } from '~/services/search-index/schedule.server'
import { dropSlackNotificationQuery } from '~/services/slack/slack-notifications.server'
import type { DB } from '~/types/db'
import { placementAssertionQueries } from './project-placement.server'
import { externalAudienceSql } from './project-share-defaults.server'
import { getOrCreateInboxContainerId } from './projects.server'

type Person = { id: string; workspaceId: string }

const hasGuestsSql = sql<boolean>`EXISTS (
  SELECT 1 FROM project_share_defaults guest
  WHERE guest.project_container_id = c.id
    AND ${externalAudienceSql(sql.ref('guest.email'), sql.ref('c.workspace_id'))}
)`

export async function projectShareEffects(
  db: Kysely<DB>,
  projectIds: string[],
): Promise<Map<string, ShareEffects>> {
  if (projectIds.length === 0) return new Map()
  const rows = await db
    .selectFrom('artifact_containers as c')
    .leftJoin('container_slack_channels as slack', (join) =>
      join
        .onRef('slack.container_id', '=', 'c.id')
        .on('slack.last_error_status', 'is', null),
    )
    .select(['c.id', 'slack.channel_name', hasGuestsSql.as('has_guests')])
    .where('c.id', 'in', projectIds)
    .execute()
  return new Map(rows.map((row) => [row.id, shareEffects(row)]))
}

function shareEffects(row: {
  has_guests: boolean
  channel_name: string | null
}): ShareEffects {
  return {
    hasGuests: Boolean(row.has_guests),
    slackChannel: row.channel_name?.replace(/^#/, '') ?? null,
  }
}

export type ShareEffects = { hasGuests: boolean; slackChannel: string | null }

export type PublisherDestination = ShareEffects & {
  projectId: string
  name: string
  baseVisibility: 'workspace' | 'private'
  canPost: boolean
}

export function findPublisherClient(
  db: Kysely<DB>,
  user: Person,
  clientId: string,
) {
  return db
    .selectFrom('publisher_clients')
    .select(['id', 'name'])
    .where('id', '=', clientId)
    .where('user_id', '=', user.id)
    .where('workspace_id', '=', user.workspaceId)
    .executeTakeFirst()
}

export async function clientOfInstalledApp(
  db: Kysely<DB>,
  user: Person,
  app: { id: string; name: string },
): Promise<string> {
  const { id } = await db
    .insertInto('publisher_clients')
    .values({
      id: nanoid(),
      user_id: user.id,
      workspace_id: user.workspaceId,
      name: app.name,
      app_id: app.id,
      created_at: nowIso(),
    })
    .onConflict((conflict) =>
      conflict
        .columns(['user_id', 'workspace_id', 'name'])
        .doUpdateSet({ app_id: app.id }),
    )
    .returning('id')
    .executeTakeFirstOrThrow()
  return id
}

export async function listPublisherDestinations(
  db: Kysely<DB>,
  user: Person,
  clientId: string,
): Promise<PublisherDestination[]> {
  const rows = await db
    .selectFrom('artifact_containers as c')
    .leftJoin('container_slack_channels as slack', (join) =>
      join
        .onRef('slack.container_id', '=', 'c.id')
        .on('slack.last_error_status', 'is', null),
    )
    .select([
      'c.id',
      'c.name',
      'c.base_visibility',
      'slack.channel_name',
      projectPlacementSql(user, sql.ref('c.id')).as('can_post'),
      hasGuestsSql.as('has_guests'),
    ])
    .where('c.id', 'in', (eb) =>
      eb
        .selectFrom('publisher_destinations')
        .select('project_id')
        .where(
          sql<boolean>`publisher_client_id IN ${clientsOfSameAppSql(user, clientId)}`,
        ),
    )
    .orderBy(sql`c.name COLLATE NOCASE`)
    .orderBy('c.id')
    .execute()
  return rows.map((row) => ({
    projectId: row.id,
    name: row.name,
    baseVisibility: row.base_visibility,
    ...shareEffects(row),
    canPost: Boolean(row.can_post),
  }))
}

export async function allowPublisherDestination(
  db: Kysely<DB>,
  user: Person,
  clientId: string,
  projectId: string,
): Promise<boolean> {
  await db
    .insertInto('publisher_destinations')
    .columns(['publisher_client_id', 'project_id', 'created_at'])
    .expression((eb) =>
      eb
        .selectFrom('publisher_clients as client')
        .select([
          'client.id',
          eb.val(projectId).as('project_id'),
          eb.val(nowIso()).as('created_at'),
        ])
        .where('client.id', '=', clientId)
        .where('client.user_id', '=', user.id)
        .where('client.workspace_id', '=', user.workspaceId)
        .where(projectPlacementSql(user, projectId)),
    )
    .onConflict((conflict) => conflict.doNothing())
    .execute()
  const allowed = await listPublisherDestinations(db, user, clientId)
  return allowed.some(
    (destination) => destination.projectId === projectId && destination.canPost,
  )
}

export async function removePublisherDestination(
  db: Kysely<DB>,
  user: Person,
  clientId: string,
  projectId: string,
): Promise<void> {
  await db
    .deleteFrom('publisher_destinations')
    .where('project_id', '=', projectId)
    .where(
      sql<boolean>`publisher_client_id IN ${clientsOfSameAppSql(user, clientId)}`,
    )
    .execute()
}

export type SetPublisherDestinationResult =
  | { kind: 'ok'; projectId: string | null; visibility: 'private' | 'project' }
  | { kind: 'not-found' | 'invalid-destination' | 'shared-elsewhere' }

export async function setPublisherArtifactDestination(
  db: Kysely<DB>,
  user: Person,
  authority: PublisherAuthority,
  shareableId: string,
  projectId: string | null,
  options: { slackNotify: boolean },
): Promise<SetPublisherDestinationResult> {
  const now = nowIso()
  const visibility = projectId ? 'project' : 'private'
  const mayPlace = projectId
    ? sql<boolean>`(${publisherDestinationSql(user.id, authority, projectId)} AND ${projectPlacementSql(user, projectId)})`
    : sql<boolean>`1 = 1`
  const mayChange = sql<boolean>`shareables.id = ${shareableId}
    AND ${publisherShareableArtifactSql(user.id, authority)} AND ${mayPlace}`
  const read = () =>
    publisherArtifacts(db, user.id, authority)
      .select([
        'shareables.container_id',
        'shareables.visibility',
        publisherShareableArtifactSql(user.id, authority).as('may_change'),
        mayPlace.as('may_place'),
      ])
      .where('shareables.id', '=', shareableId)
      .executeTakeFirst()
  const refusal = (row: Awaited<ReturnType<typeof read>>) => {
    if (!row) return { kind: 'not-found' } as const
    if (!row.may_change) return { kind: 'shared-elsewhere' } as const
    return row.may_place ? null : ({ kind: 'invalid-destination' } as const)
  }
  const current = await read()
  const refused = refusal(current)
  if (refused) return refused
  const done = { kind: 'ok', projectId, visibility } as const
  const isThere =
    current?.visibility === visibility &&
    (projectId === null || current.container_id === projectId)
  if (isThere) return done

  const containerId =
    projectId ??
    (await getOrCreateInboxContainerId(db, user.workspaceId, user.id, now))
  try {
    await runD1Batch(
      db,
      ...placementAssertionQueries(
        db,
        user.workspaceId,
        shareableId,
        sql<boolean>`EXISTS ${publisherArtifacts(db, user.id, authority).select('shareables.id').where(mayChange)}`,
        now,
      ),
      visibilityChangedEvent(db, {
        actorUserId: user.id,
        to: visibility,
        changedAt: now,
        predicate: mayChange,
      }).query,
      db
        .updateTable('shareables')
        .set({
          container_id: containerId,
          visibility,
          link_expires_at: null,
          updated_at: now,
        })
        .where(mayChange),
      db
        .deleteFrom('project_pins')
        .where('shareable_id', '=', shareableId)
        .where('container_id', '!=', containerId),
      projectSharedEventQuery(db, { shareableId, actorUserId: user.id }),
      ...(options.slackNotify
        ? []
        : [dropSlackNotificationQuery(db, shareableId)]),
    )
  } catch (error) {
    if (!isLinkPublicationError(error, 'link publication mutation missing'))
      throw error
    return refusal(await read()) ?? { kind: 'invalid-destination' }
  }
  scheduleWorkspaceSearch(user.workspaceId)
  return done
}
