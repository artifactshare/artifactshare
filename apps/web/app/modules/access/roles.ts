import { sql, type RawBuilder } from 'kysely'
import { normalizeGrantEmail } from '~/lib/grant-emails'
import { lowerEmail } from '~/lib/grant-emails.server'
import type { PlanTier } from '~/lib/plan-tier'
import type {
  ProjectBaseVisibility,
  ProjectShareRole,
} from '~/lib/shareable-types'
import { workspaceAccessRevokedSql } from './revocation'
import { activeWorkspaceAdminSql } from './workspace-admin'

const PROJECT_ROLE_RANK = {
  viewer: 1,
  contributor: 2,
  manager: 3,
} as const satisfies Record<ProjectShareRole, number>

const PROJECT_ACTION_MIN_ROLE = {
  'project.edit': 'manager',
  'project.archive': 'manager',
  'project.delete': 'manager',
  'project.deleteOthersArtifact': 'manager',
  'project.approveAccessRequest': 'manager',
} as const satisfies Record<string, ProjectShareRole>

export type ProjectAction = keyof typeof PROJECT_ACTION_MIN_ROLE

const adminRequiresTeamPlan = true

export type ProjectRoleFacts = {
  isCreator: boolean
  inProjectWorkspace: boolean
  isActiveWorkspaceAdmin: boolean
  workspacePlanTier: PlanTier
  baseVisibility: ProjectBaseVisibility
  verifiedAudienceRole: ProjectShareRole | null
}

type ProjectActor = { id: string; email: string; emailVerified: boolean }

type SqlOperand = string | RawBuilder<unknown>

export function effectiveProjectRole(
  facts: ProjectRoleFacts,
): ProjectShareRole | null {
  if (facts.isCreator && facts.inProjectWorkspace) return 'manager'
  if (
    facts.isActiveWorkspaceAdmin &&
    (facts.workspacePlanTier === 'team' || !adminRequiresTeamPlan)
  )
    return 'manager'
  if (!facts.inProjectWorkspace)
    return facts.verifiedAudienceRole ? 'viewer' : null
  const workspaceRole =
    facts.baseVisibility === 'workspace' ? 'contributor' : null
  return higherRole(facts.verifiedAudienceRole, workspaceRole)
}

function higherRole(
  a: ProjectShareRole | null,
  b: ProjectShareRole | null,
): ProjectShareRole | null {
  if (!a || !b) return a ?? b
  return PROJECT_ROLE_RANK[a] >= PROJECT_ROLE_RANK[b] ? a : b
}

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

function rankSql(role: ProjectShareRole) {
  return sql.lit(PROJECT_ROLE_RANK[role])
}

function audienceRoleRankSql(column: string) {
  const ranks = Object.entries(PROJECT_ROLE_RANK).map(
    ([role, rank]) => sql`WHEN ${sql.lit(role)} THEN ${sql.lit(rank)}`,
  )
  return sql<number>`CASE ${sql.ref(column)} ${sql.join(ranks, sql` `)} ELSE 0 END`
}

export function projectRoleRankSql(
  containerAlias: string,
  actor: ProjectActor,
): RawBuilder<number> {
  const container = (column: string) => sql.ref(`${containerAlias}.${column}`)
  const inWorkspace = inProjectWorkspaceSql(container('workspace_id'), actor.id)
  const audienceRank = actor.emailVerified
    ? sql<number>`coalesce((
        SELECT MAX(${audienceRoleRankSql('project_role_audience.role')})
        FROM project_share_defaults project_role_audience
        WHERE project_role_audience.project_container_id = ${container('id')}
          AND ${lowerEmail('project_role_audience.email')} = ${normalizeGrantEmail(actor.email)}
      ), 0)`
    : sql<number>`0`
  return sql<number>`(CASE
    WHEN ${container('created_by_id')} = ${actor.id} AND ${inWorkspace}
      THEN ${rankSql('manager')}
    WHEN ${activeWorkspaceAdminSql({
      workspaceId: container('workspace_id'),
      userId: actor.id,
      teamPlanOnly: adminRequiresTeamPlan,
    })}
      THEN ${rankSql('manager')}
    WHEN ${inWorkspace}
      THEN max(
        ${audienceRank},
        CASE WHEN ${container('base_visibility')} = 'workspace'
          THEN ${rankSql('contributor')} ELSE 0 END
      )
    ELSE min(${audienceRank}, ${rankSql('viewer')})
  END)`
}

export function projectActionAllowedSql(
  containerAlias: string,
  actor: ProjectActor,
  action: ProjectAction,
): RawBuilder<boolean> {
  return sql<boolean>`(${projectRoleRankSql(containerAlias, actor)} >= ${rankSql(
    PROJECT_ACTION_MIN_ROLE[action],
  )})`
}
