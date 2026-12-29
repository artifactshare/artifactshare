import { type Kysely, sql } from 'kysely'
import type { DB } from '~/types/db'
import { projectAudienceBlocker } from '~/lib/move-audience'
import {
  type AudienceMember,
  type FileMove,
  moveAudienceChanges,
  type MoveAudiencePreview,
  type ProjectAudience,
} from '~/lib/move-audience-delta'
import { normalizeGrantEmail } from '~/lib/grant-emails'
import { lowerEmail } from '~/lib/grant-emails.server'
import { movableShareables, projectActionAllowedSql } from '~/modules/access'
import { canPlaceIntoProject } from './project-placement.server'
import {
  getContainerSlackChannel,
  newToProjectSql,
} from '~/services/slack/slack-notifications.server'
import { externalAudienceSql } from './project-share-defaults.server'
import {
  adoptsProjectAudienceSql,
  type MoveDestination,
  projectAudienceFacts,
} from './shareable-move.server'

type MoveAudiencePreviewResult =
  | ({ kind: 'ok' } & MoveAudiencePreview)
  | { kind: 'invalid-destination' }

type Mover = {
  id: string
  workspaceId: string
  email: string
  emailVerified: boolean
}

export async function previewMoveAudience(
  db: Kysely<DB>,
  user: Mover,
  shareableIds: readonly string[],
  destination: MoveDestination,
): Promise<MoveAudiencePreviewResult> {
  const projectId =
    destination.type === 'project' ? destination.projectId : null
  if (projectId && !(await canPlaceIntoProject(db, user, projectId)))
    return { kind: 'invalid-destination' }

  const ids = JSON.stringify(shareableIds)
  const movable = await movableShareables(db, user)
    .innerJoin('users as owner', 'owner.id', 'shareables.owner_user_id')
    .leftJoin('artifact_containers as c', 'c.id', 'shareables.container_id')
    .select([
      'shareables.id',
      'shareables.visibility',
      'shareables.container_id',
      'c.kind as container_kind',
      'owner.email as owner_email',
      (projectId
        ? adoptsProjectAudienceSql(user, projectId)
        : sql<boolean>`0`
      ).as('adopts'),
      newToProjectSql(sql`${projectId}`).as('new_there'),
    ])
    .where(sql<boolean>`shareables.id IN (SELECT value FROM json_each(${ids}))`)
    .execute()
  const files = movable.filter((file) =>
    projectId
      ? file.container_id !== projectId
      : file.container_kind !== 'inbox',
  )

  const sourceIds = files.flatMap((file) =>
    file.visibility === 'project' && file.container_id
      ? [file.container_id]
      : [],
  )
  const [audiences, grants, facts, channel] = await Promise.all([
    loadProjectAudiences(db, user, [
      ...new Set([...sourceIds, ...(projectId ? [projectId] : [])]),
    ]),
    db
      .selectFrom('shareable_grants')
      .select(['shareable_id', lowerEmail('granted_email').as('email')])
      .where(
        sql<boolean>`shareable_id IN (SELECT value FROM json_each(${JSON.stringify(files.map((file) => file.id))}))`,
      )
      .execute(),
    projectId ? projectAudienceFacts(db, projectId) : null,
    projectId ? getContainerSlackChannel(db, projectId) : undefined,
  ])
  const to = projectId ? (audiences.get(projectId) ?? null) : null
  const alwaysAllowed = new Map(
    files.map((file) => [file.id, new Set([file.owner_email.toLowerCase()])]),
  )
  for (const grant of grants) {
    alwaysAllowed.get(grant.shareable_id)?.add(grant.email)
  }
  const following: FileMove[] = []
  const adopting: FileMove[] = []
  let staysPrivate = false
  let newOnKeep = false
  let newOnShare = false
  for (const file of files) {
    const allowed = alwaysAllowed.get(file.id)!
    if (file.visibility === 'project') {
      const from = audiences.get(file.container_id ?? '') ?? null
      following.push({ from, to, alwaysAllowed: allowed })
      if (file.new_there) newOnKeep = true
    } else if (file.adopts) {
      adopting.push({ from: null, to, alwaysAllowed: allowed })
      if (file.new_there) newOnShare = true
    } else if (file.visibility === 'private') {
      staysPrivate = true
    }
  }
  const mover = normalizeGrantEmail(user.email)
  return {
    kind: 'ok',
    alreadyThere: movable.length - files.length,
    keep: moveAudienceChanges(following, mover),
    share:
      adopting.length > 0
        ? moveAudienceChanges([...following, ...adopting], mover)
        : null,
    slack:
      channel && !channel.requiresReauthorization && (newOnKeep || newOnShare)
        ? {
            channel: channel.channelName.replace(/^#/, ''),
            onKeep: newOnKeep,
          }
        : null,
    keptPrivate: staysPrivate && facts ? projectAudienceBlocker(facts) : null,
  }
}

async function loadProjectAudiences(
  db: Kysely<DB>,
  user: Mover,
  projectIds: readonly string[],
): Promise<Map<string, ProjectAudience>> {
  if (projectIds.length === 0) return new Map()
  const inProjects = sql<boolean>`c.kind = 'project'
    AND c.id IN (SELECT value FROM json_each(${JSON.stringify(projectIds)}))`
  const canView = projectActionAllowedSql('c', { row: 'u' }, 'project.view')
  const [projects, insiders, invited] = await Promise.all([
    db
      .selectFrom('artifact_containers as c')
      .innerJoin('users as u', (join) => join.on('u.id', '=', user.id))
      .select(['c.id', 'c.base_visibility', canView.as('visible_to_mover')])
      .where(inProjects)
      .execute(),
    db
      .selectFrom('artifact_containers as c')
      .innerJoin('users as u', (join) =>
        join.on(sql<boolean>`(
          u.id = c.created_by_id
          OR (c.base_visibility = 'workspace' AND u.workspace_id = c.workspace_id)
          OR u.id IN (
            SELECT admin.user_id FROM workspace_members admin
            WHERE admin.workspace_id = c.workspace_id
              AND admin.status = 'active' AND admin.role IN ('owner', 'admin')
          )
        )`),
      )
      .select(['c.id', 'u.name', lowerEmail('u.email').as('email')])
      .where(inProjects)
      .where(canView)
      .execute(),
    db
      .selectFrom('project_share_defaults as d')
      .innerJoin('artifact_containers as c', 'c.id', 'd.project_container_id')
      .leftJoin('users as u', (join) =>
        join.on(
          sql<boolean>`${lowerEmail('u.email')} = ${lowerEmail('d.email')}`,
        ),
      )
      .select([
        'c.id',
        'u.name',
        lowerEmail('d.email').as('email'),
        sql<number>`${externalAudienceSql(sql.ref('d.email'), sql.ref('c.workspace_id'))}`.as(
          'external',
        ),
        sql<number>`CASE WHEN u.id IS NULL
          THEN NOT ${externalAudienceSql(sql.ref('d.email'), sql.ref('c.workspace_id'))}
          ELSE u.workspace_id = c.workspace_id AND u.kind = 'human' END`.as(
          'in_workspace',
        ),
      ])
      .where(inProjects)
      .where(sql<boolean>`(u.id IS NULL OR u.email_verified = 0 OR ${canView})`)
      .execute(),
  ])

  const people = new Map<string, Map<string, AudienceMember>>(
    projects.map((project) => [project.id, new Map()]),
  )
  for (const { id, email, name } of insiders) {
    people
      .get(id)
      ?.set(email, { email, name, external: false, inWorkspace: true })
  }
  for (const { id, email, name, external, in_workspace } of invited) {
    if (people.get(id)?.has(email)) continue
    people.get(id)?.set(email, {
      email,
      name,
      external: Boolean(external),
      inWorkspace: Boolean(in_workspace),
    })
  }
  return new Map(
    projects.map((project) => [
      project.id,
      {
        everyone: project.base_visibility === 'workspace',
        people: people.get(project.id)!,
        visibleToMover: Boolean(project.visible_to_mover),
      },
    ]),
  )
}
