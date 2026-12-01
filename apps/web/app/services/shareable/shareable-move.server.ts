import type { CliDestination } from '@artifactshare/contract'
import type { Visibility, ProjectBaseVisibility } from '~/lib/shareable-types'
import { type Kysely, sql } from 'kysely'
import type { DB } from '~/types/db'
import {
  type CliAuthority,
  allowsHumanCliMutation,
} from '~/lib/cli-authority-policy'
import {
  isWorkspaceAccessRevoked,
  isTeamWorkspaceAdmin,
  isBotOwnedArtifactAdmin,
  findWritableShareable,
  writableShareableSql,
  projectPlacementSql,
} from '~/modules/access'
import { nowIso } from '~/lib/datetime'
import {
  getOrCreateInboxContainerId,
  INBOX_CONTAINER_NAME,
} from '../project/projects.server'
import {
  placementAssertionQueries,
  listPlacementProjects,
} from '../project/project-placement.server'
import { planInTierSql } from '~/lib/plan-tier-sql.server'
import { visibilityChangedEvent } from '../events.server'
import { runD1Batch } from '~/lib/d1-batch.server'
import { isLinkPublicationError } from '../link/link-sharing.server'
import { scheduleWorkspaceSearch } from '../search-index/schedule.server'
import { externalGrantDomainSql } from '../project/project-membership.server'
import { displayTitle } from '~/lib/display-title'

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
    }
  | { kind: 'not-found' }
  | { kind: 'invalid-destination' }
  | { kind: 'bot-home-unavailable' }

type MoveDestinationOption = {
  containerId: string
  name: string
  fileCount: number
  isCurrent: boolean
  baseVisibility: ProjectBaseVisibility
  externalCount: number
}

export type MoveDestinationsResult =
  | { kind: 'not-found' }
  | {
      kind: 'ok'
      shareable: { id: string; title: string }
      inbox: { isCurrent: boolean } | null
      projects: MoveDestinationOption[]
    }

export async function moveShareableContainer(
  db: Kysely<DB>,
  user: { id: string; workspaceId: string },
  shareableId: string,
  destination: MoveDestination,
  authority: CliAuthority | null = null,
): Promise<MoveShareableResult> {
  if (!allowsHumanCliMutation(authority, true)) return { kind: 'not-found' }
  const shareable = await db
    .selectFrom('shareables')
    .select([
      'id',
      'owner_user_id',
      'container_id',
      'visibility',
      'link_expires_at',
    ])
    .where('id', '=', shareableId)
    .where('workspace_id', '=', user.workspaceId)
    .executeTakeFirst()
  if (!shareable) return { kind: 'not-found' }

  const privileged =
    (shareable.owner_user_id === user.id &&
      !(await isWorkspaceAccessRevoked(db, user.workspaceId, user.id))) ||
    (await isTeamWorkspaceAdmin(db, user, user.workspaceId)) ||
    (await isBotOwnedArtifactAdmin(db, user, shareable.owner_user_id))
  const collaborativeMove =
    (await findWritableShareable(db, user, shareableId, null)) !== null
  const allowed = privileged || collaborativeMove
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
  const sourceAuthority = sql<boolean>`(
    ${writableShareableSql(user, null)} OR EXISTS (
      SELECT 1 FROM workspace_members move_admin
      JOIN workspaces move_workspace ON move_workspace.id = move_admin.workspace_id
      JOIN users move_owner ON move_owner.id = shareables.owner_user_id
      WHERE move_admin.workspace_id = shareables.workspace_id
        AND move_admin.user_id = ${user.id} AND move_admin.status = 'active'
        AND move_admin.role IN ('owner', 'admin')
        AND (${planInTierSql('move_workspace.plan', ['team'])} OR move_owner.kind = 'bot')
    )
  )`
  const sourcePredicate = sql<boolean>`shareables.id = ${shareableId}
    AND shareables.workspace_id = ${user.workspaceId} AND ${sourceAuthority}`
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
  const mutationPredicate = sql<boolean>`${sourcePredicate} AND ${destinationPredicate}`
  const queries = placementAssertionQueries(
    db,
    user.workspaceId,
    shareableId,
    sql<boolean>`EXISTS (SELECT 1 FROM shareables WHERE ${mutationPredicate})`,
    now,
  )
  if (moved) {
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
        })
        .where(mutationPredicate),
      db.deleteFrom('project_pins').where('shareable_id', '=', shareableId),
    )
  }
  try {
    await runD1Batch(db, ...queries)
  } catch (err) {
    if (isLinkPublicationError(err, 'link publication mutation missing')) {
      const source = await db
        .selectFrom('shareables')
        .select('id')
        .where(sourcePredicate)
        .executeTakeFirst()
      return { kind: source ? 'invalid-destination' : 'not-found' }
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

  return {
    kind: 'ok',
    containerId: destContainerId,
    containerName: destName,
    visibility,
    projectAudienceMayChange:
      shareable.visibility === 'project' &&
      destination.type === 'project' &&
      moved,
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
      'shareables.owner_user_id',
      'shareables.name',
      'shareables.title_override',
      'shareables.derived_title',
      'shareables.container_id',
      'c.kind as current_kind',
    ])
    .where('shareables.id', '=', shareableId)
    .where('shareables.workspace_id', '=', user.workspaceId)
    .executeTakeFirst()
  if (!shareable) return { kind: 'not-found' }

  const allowed =
    (shareable.owner_user_id === user.id &&
      !(await isWorkspaceAccessRevoked(db, user.workspaceId, user.id))) ||
    (await isTeamWorkspaceAdmin(db, user, user.workspaceId)) ||
    (await isBotOwnedArtifactAdmin(db, user, shareable.owner_user_id)) ||
    (await findWritableShareable(db, user, shareableId, null)) !== null
  if (!allowed) return { kind: 'not-found' }

  const [projects, externalRows] = await Promise.all([
    listPlacementProjects(db, user.workspaceId, {
      id: user.id,
      email: user.email,
      emailVerified: user.emailVerified,
    }),
    db
      .selectFrom('project_share_defaults as d')
      .innerJoin('artifact_containers as c', 'c.id', 'd.project_container_id')
      .innerJoin('workspaces as w', 'w.id', 'c.workspace_id')
      .select((eb) => [
        'd.project_container_id as containerId',
        eb.fn.count<number>('d.id').as('externalCount'),
      ])
      .where('c.workspace_id', '=', user.workspaceId)
      .where(externalGrantDomainSql)
      .groupBy('d.project_container_id')
      .execute(),
  ])
  const externalCounts = new Map(
    externalRows.map((r) => [r.containerId, Number(r.externalCount)]),
  )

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
      baseVisibility: p.baseVisibility,
      externalCount: externalCounts.get(p.id) ?? 0,
    })),
  }
}
