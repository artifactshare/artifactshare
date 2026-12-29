import type { CliDestination } from '@artifactshare/contract'
import type { Visibility } from '~/lib/shareable-types'
import { dropSlackNotificationQuery } from '~/services/slack/slack-notifications.server'
import { type Kysely, type RawBuilder, sql } from 'kysely'
import type { DB } from '~/types/db'
import {
  type CliAuthority,
  allowsHumanCliMutation,
} from '~/lib/cli-authority-policy'
import {
  activeWorkspaceAdminSql,
  audienceManageableSql,
  isHomeWorkspaceAdmin,
  hasShareableOwnerAuthority,
  findWritableShareable,
  movableShareableSql,
  movableShareables,
  projectPlacementSql,
} from '~/modules/access'
import { nowIso } from '~/lib/datetime'
import { lowerEmail } from '~/lib/grant-emails.server'
import {
  getOrCreateInboxContainerId,
  INBOX_CONTAINER_NAME,
} from './projects.server'
import {
  placementAssertionQueries,
  listPlacementProjects,
} from './project-placement.server'
import {
  projectSharedEventQuery,
  visibilityChangedEvent,
} from '~/services/events.server'
import { runD1Batch } from '~/lib/d1-batch.server'
import { isLinkPublicationError } from '~/modules/sharing'
import { scheduleWorkspaceSearch } from '~/services/search-index/schedule.server'
import { externalAudienceSql } from './project-share-defaults.server'
import { displayTitle } from '~/lib/display-title'
import {
  type MoveAudienceOutcome,
  type ProjectAudienceFacts,
  moveAudienceOutcome,
} from '~/lib/move-audience'

export type MoveDestination =
  | { type: 'inbox' }
  | { type: 'project'; projectId: string }

export function moveDestinationFromWire(
  destination: CliDestination,
): MoveDestination {
  return destination === 'home'
    ? { type: 'inbox' }
    : { type: 'project', projectId: destination.project_id }
}

export type MoveShareableResult =
  | {
      kind: 'ok'
      containerId: string
      containerName: string
      visibility: Visibility
      projectAudienceMayChange: boolean
      audience: MoveAudienceOutcome
    }
  | { kind: 'not-found' }
  | { kind: 'invalid-destination' }
  | { kind: 'audience-change-not-allowed' }
  | { kind: 'bot-home-unavailable' }

type MoveDestinationOption = {
  containerId: string
  name: string
  fileCount: number
  isCurrent: boolean
}

export type MoveDestinationsResult =
  | { kind: 'not-found' }
  | {
      kind: 'ok'
      shareable: { id: string; title: string }
      inbox: { isCurrent: boolean } | null
      projects: MoveDestinationOption[]
    }

export function adoptsProjectAudienceSql(
  user: { id: string },
  projectId: string,
): RawBuilder<boolean> {
  return sql<boolean>`(shareables.visibility = 'private'
    AND shareables.container_id IS NOT ${projectId}
    AND (shareables.owner_user_id = ${user.id} OR (
      ${activeWorkspaceAdminSql({
        workspaceId: sql.ref('shareables.workspace_id'),
        userId: user.id,
      })}
      AND EXISTS (
        SELECT 1 FROM users adopt_owner
        WHERE adopt_owner.id = shareables.owner_user_id
          AND adopt_owner.kind = 'bot'
      )
    ))
    AND EXISTS (
      SELECT 1 FROM artifact_containers adopt_project
      WHERE adopt_project.id = ${projectId}
        AND adopt_project.kind = 'project'
        AND adopt_project.base_visibility = 'private'
        AND NOT EXISTS (
          SELECT 1 FROM project_share_defaults adopt_default
          WHERE adopt_default.project_container_id = adopt_project.id
            AND ${externalAudienceSql(
              sql.ref('adopt_default.email'),
              sql.ref('adopt_project.workspace_id'),
            )}
        )
    ))`
}

function audienceEmailsSql(
  projectId: RawBuilder<unknown>,
): RawBuilder<unknown> {
  return sql`
    SELECT ${lowerEmail('d.email')} AS email FROM project_share_defaults d
    JOIN artifact_containers c ON c.id = d.project_container_id
    WHERE c.id = ${projectId} AND (
      c.base_visibility = 'private'
      OR ${externalAudienceSql(sql.ref('d.email'), sql.ref('c.workspace_id'))}
      OR EXISTS (
        SELECT 1 FROM users bot
        WHERE bot.kind = 'bot'
          AND ${lowerEmail('bot.email')} = ${lowerEmail('d.email')}
      )
    )
    UNION
    SELECT ${lowerEmail('creator.email')} AS email FROM artifact_containers c
    JOIN users creator ON creator.id = c.created_by_id
    WHERE c.id = ${projectId} AND c.base_visibility = 'private'`
}

function moveKeepsAudienceSql(
  destination: MoveDestination,
): RawBuilder<boolean> {
  if (destination.type === 'inbox')
    return sql<boolean>`shareables.visibility <> 'project'`
  const from = sql.ref('shareables.container_id')
  const to = sql`${destination.projectId}`
  return sql<boolean>`(
    shareables.visibility <> 'project'
    OR shareables.container_id = ${to}
    OR (
      EXISTS (
        SELECT 1 FROM artifact_containers audience_from
        JOIN artifact_containers audience_to
          ON audience_to.base_visibility = audience_from.base_visibility
        WHERE audience_from.id = ${from} AND audience_to.id = ${to}
      )
      AND NOT EXISTS (
        SELECT 1 FROM (
          SELECT email FROM (${audienceEmailsSql(from)})
          UNION ALL
          SELECT email FROM (${audienceEmailsSql(to)})
        ) GROUP BY email HAVING count(*) = 1
      )
    )
  )`
}

export async function projectAudienceFacts(
  db: Kysely<DB>,
  projectId: string,
): Promise<ProjectAudienceFacts> {
  const row = await db
    .selectFrom('artifact_containers as c')
    .select((eb) => [
      'c.base_visibility',
      eb
        .selectFrom('project_share_defaults as d')
        .select((inner) => inner.fn.countAll<number>().as('n'))
        .whereRef('d.project_container_id', '=', 'c.id')
        .where(
          externalAudienceSql(sql.ref('d.email'), sql.ref('c.workspace_id')),
        )
        .as('external_count'),
    ])
    .where('c.id', '=', projectId)
    .executeTakeFirstOrThrow()
  return {
    baseVisibility: row.base_visibility,
    externalCount: Number(row.external_count ?? 0),
  }
}

export async function moveShareableContainer(
  db: Kysely<DB>,
  user: {
    id: string
    workspaceId: string
    email?: string | null
    emailVerified?: boolean
  },
  shareableId: string,
  destination: MoveDestination,
  authority: CliAuthority | null = null,
  options: { keepVisibility?: boolean; slackNotify?: boolean } = {},
): Promise<MoveShareableResult> {
  if (!allowsHumanCliMutation(authority, true)) return { kind: 'not-found' }
  const shareable = await db
    .selectFrom('shareables')
    .select([
      'id',
      'artifact_kind',
      'owner_user_id',
      'workspace_id',
      'container_id',
      'visibility',
      'link_expires_at',
    ])
    .where('id', '=', shareableId)
    .where('workspace_id', '=', user.workspaceId)
    .executeTakeFirst()
  if (!shareable) return { kind: 'not-found' }

  const ownerAuthorized = await hasShareableOwnerAuthority(db, user, shareable)
  const allowed =
    ownerAuthorized ||
    (await isHomeWorkspaceAdmin(db, user, user.workspaceId)) ||
    (await findWritableShareable(db, user, shareableId, null)) !== null
  if (!allowed) return { kind: 'not-found' }

  const now = nowIso()

  let destContainerId: string
  let destName: string
  if (destination.type === 'inbox') {
    const owner = await db
      .selectFrom('users')
      .select('kind')
      .where('id', '=', shareable.owner_user_id)
      .executeTakeFirst()
    if (owner?.kind === 'bot') return { kind: 'bot-home-unavailable' }
    destContainerId = await getOrCreateInboxContainerId(
      db,
      user.workspaceId,
      shareable.owner_user_id,
      now,
    )
    destName = INBOX_CONTAINER_NAME
  } else {
    const project = await db
      .selectFrom('artifact_containers')
      .select(['id', 'name'])
      .where('id', '=', destination.projectId)
      .where(projectPlacementSql(user, destination.projectId))
      .where('workspace_id', '=', user.workspaceId)
      .where('kind', '=', 'project')
      .where('archived_at', 'is', null)
      .executeTakeFirst()
    if (!project) return { kind: 'invalid-destination' }
    destContainerId = project.id
    destName = project.name
  }

  const moved = shareable.container_id !== destContainerId
  const sourcePredicate = sql<boolean>`shareables.id = ${shareableId}
    AND shareables.workspace_id = ${user.workspaceId} AND ${movableShareableSql(user)}`
  const destinationPredicate =
    destination.type === 'project'
      ? projectPlacementSql(user, destContainerId)
      : sql<boolean>`EXISTS (
        SELECT 1 FROM artifact_containers move_home
        JOIN users move_owner ON move_owner.id = move_home.owner_user_id
        WHERE move_home.id = ${destContainerId} AND move_home.kind = 'inbox'
          AND move_home.workspace_id = shareables.workspace_id
          AND move_home.owner_user_id = shareables.owner_user_id AND move_owner.kind = 'human'
      )`
  const audiencePredicate = sql<boolean>`(${audienceManageableSql(user)} OR ${moveKeepsAudienceSql(destination)})`
  const mutationPredicate = sql<boolean>`${sourcePredicate} AND ${destinationPredicate}`
  const refusal = async () => {
    const source = await movableShareables(db, user)
      .select(audiencePredicate.as('audience_allowed'))
      .where('shareables.id', '=', shareableId)
      .executeTakeFirst()
    if (!source) return { kind: 'not-found' } as const
    return source.audience_allowed
      ? null
      : ({ kind: 'audience-change-not-allowed' } as const)
  }
  const refused = await refusal()
  if (refused) return refused
  const queries = [
    mutationPredicate,
    sql<boolean>`shareables.id = ${shareableId} AND ${audiencePredicate}`,
  ].flatMap((predicate) =>
    placementAssertionQueries(
      db,
      user.workspaceId,
      shareableId,
      sql<boolean>`EXISTS (SELECT 1 FROM shareables WHERE ${predicate})`,
      now,
    ),
  )
  const adoption =
    moved &&
    ownerAuthorized &&
    destination.type === 'project' &&
    shareable.visibility === 'private' &&
    !options.keepVisibility
      ? sql<boolean>`${mutationPredicate} AND ${adoptsProjectAudienceSql(user, destContainerId)}`
      : null
  if (moved) {
    if (adoption) {
      queries.push(
        visibilityChangedEvent(db, {
          actorUserId: user.id,
          to: 'project',
          changedAt: now,
          predicate: adoption,
        }).query,
      )
    }
    if (destination.type === 'inbox') {
      queries.push(
        visibilityChangedEvent(db, {
          actorUserId: user.id,
          to: 'private',
          changedAt: now,
          predicate: sql<boolean>`${mutationPredicate} AND visibility = 'project'`,
        }).query,
      )
    }
    queries.push(
      db
        .updateTable('shareables')
        .set({
          container_id: destContainerId,
          updated_at: now,
          ...(destination.type === 'inbox'
            ? {
                visibility: sql<Visibility>`CASE WHEN visibility = 'project' THEN 'private' ELSE visibility END`,
                link_expires_at: sql<
                  string | null
                >`CASE WHEN visibility = 'project' THEN NULL ELSE link_expires_at END`,
              }
            : {}),
          ...(adoption
            ? {
                visibility: sql<Visibility>`CASE WHEN ${adoptsProjectAudienceSql(user, destContainerId)} THEN 'project' ELSE visibility END`,
              }
            : {}),
        })
        .where(mutationPredicate),
      db.deleteFrom('project_pins').where('shareable_id', '=', shareableId),
      projectSharedEventQuery(db, { shareableId, actorUserId: user.id }),
      ...(options.slackNotify === false
        ? [dropSlackNotificationQuery(db, shareableId)]
        : []),
    )
  }
  try {
    await runD1Batch(db, ...queries)
  } catch (err) {
    if (isLinkPublicationError(err, 'link publication mutation missing')) {
      return (await refusal()) ?? { kind: 'invalid-destination' }
    }
    throw err
  }
  scheduleWorkspaceSearch(user.workspaceId)
  const after = await db
    .selectFrom('shareables')
    .select('visibility')
    .where('id', '=', shareableId)
    .executeTakeFirst()
  const visibility = after?.visibility ?? shareable.visibility
  const eligible =
    moved &&
    ownerAuthorized &&
    destination.type === 'project' &&
    shareable.visibility === 'private'

  return {
    kind: 'ok',
    containerId: destContainerId,
    containerName: destName,
    visibility,
    projectAudienceMayChange:
      shareable.visibility === 'project' &&
      destination.type === 'project' &&
      moved,
    audience: eligible
      ? moveAudienceOutcome({
          eligible,
          callerSetVisibility: options.keepVisibility === true,
          after: visibility,
          destination: await projectAudienceFacts(db, destContainerId),
        })
      : { kind: 'unchanged' },
  }
}

export async function listMoveDestinations(
  db: Kysely<DB>,
  user: {
    id: string
    workspaceId: string
    email: string
    emailVerified: boolean
  },
  shareableId: string,
): Promise<MoveDestinationsResult> {
  const shareable = await db
    .selectFrom('shareables')
    .leftJoin('artifact_containers as c', 'c.id', 'shareables.container_id')
    .select([
      'shareables.id',
      'shareables.artifact_kind',
      'shareables.owner_user_id',
      'shareables.workspace_id',
      'shareables.name',
      'shareables.title_override',
      'shareables.derived_title',
      'shareables.container_id',
      'shareables.visibility',
      'c.kind as current_kind',
    ])
    .where('shareables.id', '=', shareableId)
    .where('shareables.workspace_id', '=', user.workspaceId)
    .executeTakeFirst()
  if (!shareable) return { kind: 'not-found' }

  const privileged =
    (await hasShareableOwnerAuthority(db, user, shareable)) ||
    (await isHomeWorkspaceAdmin(db, user, user.workspaceId))
  if (
    !privileged &&
    (await findWritableShareable(db, user, shareableId, null)) === null
  )
    return { kind: 'not-found' }

  const projects = await listPlacementProjects(db, user.workspaceId, {
    id: user.id,
    email: user.email,
    emailVerified: user.emailVerified,
  })

  return {
    kind: 'ok',
    shareable: {
      id: shareable.id,
      title: displayTitle({
        name: shareable.name,
        derivedTitle: shareable.derived_title,
        titleOverride: shareable.title_override,
      }),
    },
    inbox:
      (await db
        .selectFrom('users')
        .select('id')
        .where('id', '=', shareable.owner_user_id)
        .where('kind', '=', 'bot')
        .executeTakeFirst()) === undefined
        ? { isCurrent: shareable.current_kind === 'inbox' }
        : null,
    projects: projects.map((p) => ({
      containerId: p.id,
      name: p.name,
      fileCount: p.fileCount,
      isCurrent: p.id === shareable.container_id,
    })),
  }
}
