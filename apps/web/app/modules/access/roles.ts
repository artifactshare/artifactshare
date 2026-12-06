import { sql, type Kysely, type RawBuilder } from 'kysely'
import type { DB } from '~/types/db'
import { normalizeGrantEmail } from '~/lib/grant-emails'
import { lowerEmail } from '~/lib/grant-emails.server'
import {
  PROJECT_SHARE_ROLES,
  type ProjectBaseVisibility,
  type ProjectShareRole,
  type ProjectWorkspaceDefaultRole,
} from '~/lib/shareable-types'
import { workspaceAccessRevokedSql } from './revocation'
import { activeWorkspaceAdminSql } from './workspace-admin'

const PROJECT_ROLE_RANK = {
  viewer: 1,
  contributor: 2,
  manager: 3,
} as const satisfies Record<ProjectShareRole, number>

const PROJECT_ACTION_MIN_ROLE = {
  'project.view': 'viewer',
  'artifact.write': 'contributor',
  'project.post': 'contributor',
  'project.edit': 'manager',
  'project.archive': 'manager',
  'project.delete': 'manager',
  'project.deleteOthersArtifact': 'manager',
  'project.approveAccessRequest': 'manager',
  'project.bots.manage': 'manager',
} as const satisfies Record<string, ProjectShareRole>

export type ProjectAction = keyof typeof PROJECT_ACTION_MIN_ROLE

export type ProjectRoleFacts = {
  isCreator: boolean
  inProjectWorkspace: boolean
  workspaceAccessRevoked: boolean
  isHomeWorkspaceAdmin: boolean
  baseVisibility: ProjectBaseVisibility
  workspaceDefaultRole: ProjectWorkspaceDefaultRole
  actorKind: 'human' | 'bot' | 'scoped-bot'
  verifiedAudienceRole: ProjectShareRole | null
}

export function effectiveProjectRole(
  facts: ProjectRoleFacts,
): ProjectShareRole | null {
  if (facts.workspaceAccessRevoked) return null
  if (facts.isCreator && facts.inProjectWorkspace) return 'manager'
  if (facts.isHomeWorkspaceAdmin) return 'manager'
  if (!facts.inProjectWorkspace)
    return facts.verifiedAudienceRole ? 'viewer' : null
  return higherRole(facts.verifiedAudienceRole, workspaceRole(facts))
}

function workspaceRole(
  facts: ProjectRoleFacts,
): ProjectWorkspaceDefaultRole | null {
  if (facts.baseVisibility !== 'workspace') return null
  switch (facts.actorKind) {
    case 'human':
      return facts.workspaceDefaultRole
    case 'bot':
      return 'contributor'
    case 'scoped-bot':
      return null
  }
}

function rolesAtLeast(atLeast: ProjectShareRole): ProjectShareRole[] {
  return PROJECT_SHARE_ROLES.filter(
    (role) => PROJECT_ROLE_RANK[role] >= PROJECT_ROLE_RANK[atLeast],
  )
}

function higherRole(
  a: ProjectShareRole | null,
  b: ProjectShareRole | null,
): ProjectShareRole | null {
  if (!a || !b) return a ?? b
  return PROJECT_ROLE_RANK[a] >= PROJECT_ROLE_RANK[b] ? a : b
}

export function projectRoleAllows(
  role: ProjectShareRole | null | undefined,
  action: ProjectAction,
): boolean {
  return (
    role != null &&
    PROJECT_ROLE_RANK[role] >=
      PROJECT_ROLE_RANK[PROJECT_ACTION_MIN_ROLE[action]]
  )
}

export function projectRoleFromRank(rank: number): ProjectShareRole | null {
  return (
    PROJECT_SHARE_ROLES.find((role) => PROJECT_ROLE_RANK[role] === rank) ?? null
  )
}

type ProjectRoleRungs<T> = {
  inWorkspace: () => T
  active: () => T
  workspaceProject: (atLeast: ProjectShareRole) => T
  creator: () => T
  workspaceAdmin: () => T
  audience: (atLeast: ProjectShareRole) => T
  all: (parts: T[]) => T
  any: (parts: T[]) => T
}

function projectRoleReaches<T>(
  min: ProjectShareRole,
  rungs: ProjectRoleRungs<T>,
): T {
  const inWorkspace = rungs.inWorkspace()
  const inside = [
    ...(PROJECT_ROLE_RANK.contributor >= PROJECT_ROLE_RANK[min]
      ? [rungs.workspaceProject(min)]
      : []),
    rungs.creator(),
    ...(min === 'viewer' ? [] : [rungs.audience(min)]),
  ]
  return rungs.all([
    rungs.any([
      rungs.all([inWorkspace, rungs.any(inside)]),
      rungs.workspaceAdmin(),
      ...(min === 'viewer' ? [rungs.audience('viewer')] : []),
    ]),
    rungs.active(),
  ])
}

export function projectActionReaches<T>(
  action: ProjectAction,
  rungs: ProjectRoleRungs<T>,
): T {
  return projectRoleReaches(PROJECT_ACTION_MIN_ROLE[action], rungs)
}

type SqlOperand = string | RawBuilder<unknown>

type ProjectActor =
  | { id: string; email: string; emailVerified: boolean }
  | { row: string }

export function inProjectWorkspaceSql(
  workspaceId: RawBuilder<unknown>,
  userId: SqlOperand,
): RawBuilder<boolean> {
  return sql<boolean>`(
    EXISTS (
      SELECT 1
      FROM users project_workspace_user
      WHERE project_workspace_user.id = ${userId}
        AND project_workspace_user.workspace_id = ${workspaceId}
    )
    AND NOT ${workspaceAccessRevokedSql(workspaceId, userId)}
  )`
}

function actorTerms(actor: ProjectActor) {
  if ('row' in actor) {
    const column = (name: string) => sql.ref(`${actor.row}.${name}`)
    const home = (workspaceId: RawBuilder<unknown>) =>
      sql<boolean>`${column('workspace_id')} = ${workspaceId}`
    return {
      id: column('id'),
      home,
      revoked: (workspaceId: RawBuilder<unknown>) =>
        workspaceAccessRevokedSql(workspaceId, column('id')),
      bot: sql<boolean>`${column('kind')} = 'bot'`,
      email: (emailColumn: string) => sql<boolean>`(
        ${column('email_verified')} = 1
        AND ${lowerEmail(emailColumn)} = ${lowerEmail(`${actor.row}.email`)}
      )`,
    }
  }
  const email = actor.emailVerified ? normalizeGrantEmail(actor.email) : null
  return {
    id: sql`${actor.id}`,
    home: (workspaceId: RawBuilder<unknown>) => sql<boolean>`EXISTS (
      SELECT 1
      FROM users project_home_user
      WHERE project_home_user.id = ${actor.id}
        AND project_home_user.workspace_id = ${workspaceId}
    )`,
    revoked: (workspaceId: RawBuilder<unknown>) =>
      workspaceAccessRevokedSql(workspaceId, actor.id),
    bot: sql<boolean>`EXISTS (
      SELECT 1
      FROM users project_bot_user
      WHERE project_bot_user.id = ${actor.id}
        AND project_bot_user.kind = 'bot'
    )`,
    email: (emailColumn: string) =>
      email === null
        ? sql<boolean>`0 = 1`
        : sql<boolean>`${lowerEmail(emailColumn)} = ${email}`,
  }
}

type ProjectActionOptions = {
  creatorAndAdmin?: RawBuilder<boolean>
  explicitBotRoles?: boolean
}

function projectRoleReachesSql(
  containerAlias: string,
  actor: ProjectActor,
  min: ProjectShareRole,
  options: ProjectActionOptions,
): RawBuilder<boolean> {
  const container = (column: string) => sql.ref(`${containerAlias}.${column}`)
  const workspaceId = container('workspace_id')
  const terms = actorTerms(actor)
  const creatorAndAdmin = (rung: RawBuilder<boolean>) =>
    options.creatorAndAdmin
      ? sql<boolean>`(${options.creatorAndAdmin} AND ${rung})`
      : rung
  return projectRoleReaches<RawBuilder<boolean>>(min, {
    inWorkspace: () => terms.home(workspaceId),
    active: () => sql<boolean>`NOT ${terms.revoked(workspaceId)}`,
    workspaceProject: (atLeast) => {
      const workspace = options.explicitBotRoles
        ? sql<boolean>`(${container('base_visibility')} = 'workspace' AND NOT ${terms.bot})`
        : sql<boolean>`${container('base_visibility')} = 'workspace'`
      if (atLeast === 'viewer') return workspace
      const defaultRole = sql<boolean>`${container('workspace_default_role')} IN (${sql.join(rolesAtLeast(atLeast).map((role) => sql.lit(role)))})`
      return sql<boolean>`(
        ${workspace}
        AND ${options.explicitBotRoles ? defaultRole : sql<boolean>`(${defaultRole} OR ${terms.bot})`}
      )`
    },
    creator: () =>
      creatorAndAdmin(
        sql<boolean>`${container('created_by_id')} = ${terms.id}`,
      ),
    workspaceAdmin: () =>
      creatorAndAdmin(sql<boolean>`(
        ${terms.home(workspaceId)}
        AND ${activeWorkspaceAdminSql({ workspaceId, userId: terms.id })}
      )`),
    audience: (atLeast) => {
      const roleFilter =
        atLeast === 'viewer'
          ? sql``
          : sql`AND project_role_audience.role IN (${sql.join(rolesAtLeast(atLeast).map((role) => sql.lit(role)))})`
      return sql<boolean>`EXISTS (
        SELECT 1
        FROM project_share_defaults project_role_audience
        WHERE project_role_audience.project_container_id = ${container('id')}
          ${roleFilter}
          AND ${terms.email('project_role_audience.email')}
      )`
    },
    all: (parts) => sql<boolean>`(${sql.join(parts, sql` AND `)})`,
    any: (parts) => sql<boolean>`(${sql.join(parts, sql` OR `)})`,
  })
}

export function projectActionAllowedSql(
  containerAlias: string,
  actor: ProjectActor,
  action: ProjectAction,
  options: ProjectActionOptions = {},
): RawBuilder<boolean> {
  return projectRoleReachesSql(
    containerAlias,
    actor,
    PROJECT_ACTION_MIN_ROLE[action],
    options,
  )
}

export function projectRoleRankSql(
  containerAlias: string,
  actor: ProjectActor,
  options: ProjectActionOptions = {},
): RawBuilder<number> {
  const ranks = [...PROJECT_SHARE_ROLES]
    .reverse()
    .map(
      (role) =>
        sql`WHEN ${projectRoleReachesSql(containerAlias, actor, role, options)} THEN ${sql.lit(PROJECT_ROLE_RANK[role])}`,
    )
  return sql<number>`(CASE ${sql.join(ranks, sql` `)} ELSE 0 END)`
}

export async function canActOnUnarchivedProject(
  db: Kysely<DB>,
  workspaceId: string,
  projectId: string,
  actor: ProjectActor,
  action: ProjectAction,
): Promise<boolean> {
  const row = await db
    .selectFrom('artifact_containers as c')
    .select('c.id')
    .where('c.id', '=', projectId)
    .where(unarchivedProjectActionSql(workspaceId, projectId, actor, action))
    .executeTakeFirst()
  return row !== undefined
}

export function unarchivedProjectActionSql(
  workspaceId: string,
  projectId: string,
  actor: ProjectActor,
  action: ProjectAction,
): RawBuilder<boolean> {
  return sql<boolean>`
    EXISTS (
      SELECT 1
      FROM artifact_containers project_action_container
      WHERE project_action_container.id = ${projectId}
        AND project_action_container.workspace_id = ${workspaceId}
        AND project_action_container.kind = 'project'
        AND project_action_container.archived_at IS NULL
        AND ${projectActionAllowedSql('project_action_container', actor, action)}
    )`
}
