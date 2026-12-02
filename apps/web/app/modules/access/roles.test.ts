import type { DatabaseSync } from 'node:sqlite'
import { sql, type Kysely, type RawBuilder } from 'kysely'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { normalizeGrantEmail } from '~/lib/grant-emails'
import { lowerEmail } from '~/lib/grant-emails.server'
import { planTier } from '~/lib/plan-tier'
import type { ProjectShareRole } from '~/lib/shareable-types'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'
import { activeWorkspaceAdminSql } from './workspace-admin'
import { workspaceAccessRevokedSql } from './revocation'
import {
  canActOnUnarchivedProject,
  canEditProjectContainer,
} from '~/services/project/projects.server'
import {
  effectiveProjectRole,
  projectActionAllowedSql,
  projectRoleRankSql,
  type ProjectAction,
} from './roles'

vi.mock('cloudflare:workers', () => ({ env: {} }))

type SqlOperand = string | RawBuilder<unknown>
type Actor = { id: string; email: string; emailVerified: boolean }

function oldInProjectWorkspaceSql(
  workspaceId: RawBuilder<unknown>,
  userId: string | RawBuilder<unknown>,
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

function oldProjectContainerEditAuthoritySql(
  workspaceId: SqlOperand,
  projectId: SqlOperand,
  actor: Actor,
): RawBuilder<boolean> {
  return sql<boolean>`
    EXISTS (
      SELECT 1
      FROM artifact_containers project_editor_container
      WHERE project_editor_container.id = ${projectId}
        AND project_editor_container.workspace_id = ${workspaceId}
        AND project_editor_container.kind = 'project'
        AND project_editor_container.archived_at IS NULL
        AND ${oldManagesProjectSql('project_editor_container', actor)}
    )`
}

function oldManagesProjectSql(
  containerAlias: string,
  actor: Actor,
): RawBuilder<boolean> {
  const container = (column: string) => sql.ref(`${containerAlias}.${column}`)
  const managerEmail = actor.emailVerified
    ? normalizeGrantEmail(actor.email)
    : null
  return sql<boolean>`(
    (
      ${container('created_by_id')} = ${actor.id}
      AND ${oldInProjectWorkspaceSql(container('workspace_id'), actor.id)}
    )
    OR ${activeWorkspaceAdminSql({
      workspaceId: container('workspace_id'),
      userId: actor.id,
      teamPlanOnly: true,
    })}
    OR (
      ${managerEmail} IS NOT NULL
      AND EXISTS (
        SELECT 1
        FROM project_share_defaults project_editor_manager
        WHERE project_editor_manager.project_container_id = ${container('id')}
          AND project_editor_manager.role = 'manager'
          AND ${lowerEmail('project_editor_manager.email')} = ${managerEmail}
      )
      AND ${oldInProjectWorkspaceSql(container('workspace_id'), actor.id)}
    )
  )`
}

function oldApproveProjectGuardSql(
  projectAlias: string,
  user: Actor,
): RawBuilder<boolean> {
  const project = (column: string) => sql.ref(`${projectAlias}.${column}`)
  const managerEmail = user.emailVerified
    ? normalizeGrantEmail(user.email)
    : null
  const workspaceAccessRevoked = workspaceAccessRevokedSql(
    project('workspace_id'),
    user.id,
  )
  return sql<boolean>`(
    ${project('kind')} = 'project'
    AND ${project('archived_at')} IS NULL
    AND (
      (
        ${project('created_by_id')} = ${user.id}
        AND NOT ${workspaceAccessRevoked}
      )
      OR ${activeWorkspaceAdminSql({
        workspaceId: project('workspace_id'),
        userId: user.id,
        teamPlanOnly: true,
      })}
      OR (
        ${managerEmail} IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM project_share_defaults current_manager
          WHERE current_manager.project_container_id = ${project('id')}
            AND current_manager.role = 'manager'
            AND ${lowerEmail('current_manager.email')} = ${managerEmail}
        )
        AND ${oldInProjectWorkspaceSql(project('workspace_id'), user.id)}
      )
    )
  )`
}

const PLANS = ['free', 'plus', 'team'] as const
const KINDS = ['human', 'bot', 'stopped bot'] as const
const HOMES = ['project workspace', 'other workspace'] as const
const MEMBERSHIPS = [
  null,
  ...(['member', 'admin', 'owner'] as const).flatMap((role) =>
    (['active', 'removed'] as const).map((status) => ({ role, status })),
  ),
]
const BASES = ['workspace', 'private'] as const
const AUDIENCE_ROLES = [null, 'viewer', 'contributor', 'manager'] as const
const MANAGER_ACTIONS = [
  'project.edit',
  'project.archive',
  'project.delete',
  'project.deleteOthersArtifact',
  'project.approveAccessRequest',
] as const satisfies readonly ProjectAction[]
const RANK = { viewer: 1, contributor: 2, manager: 3 } as const

type ActorCase = {
  index: number
  plan: (typeof PLANS)[number]
  kind: (typeof KINDS)[number]
  home: (typeof HOMES)[number]
  membership: (typeof MEMBERSHIPS)[number]
  verified: boolean
  actor: Actor
}

type ProjectCase = {
  id: string
  base: (typeof BASES)[number]
  archived: boolean
  creator: boolean
  audienceRole: (typeof AUDIENCE_ROLES)[number]
}

const T = '2026-12-01T00:00:00.000Z'

function seedMatrix(sqlite: DatabaseSync) {
  const actors: ActorCase[] = []
  const projects = new Map<number, ProjectCase[]>()
  const insertWorkspace = sqlite.prepare(
    'INSERT INTO workspaces (id, name, created_at, plan) VALUES (?, ?, ?, ?)',
  )
  const insertUser = sqlite.prepare(
    `INSERT INTO users (id, email, email_verified, name, created_at, updated_at,
       workspace_id, kind, bot_stopped_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  )
  const insertMember = sqlite.prepare(
    `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )
  const insertProject = sqlite.prepare(
    `INSERT INTO artifact_containers (id, workspace_id, kind, created_by_id, name,
       archived_at, created_at, updated_at, base_visibility)
     VALUES (?, ?, 'project', ?, ?, ?, ?, ?, ?)`,
  )
  const insertAudience = sqlite.prepare(
    `INSERT INTO project_share_defaults (id, project_container_id, email, role,
       created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?)`,
  )

  sqlite.exec('BEGIN')
  insertWorkspace.run('ws-elsewhere', 'Elsewhere', T, 'team')
  let index = 0
  for (const plan of PLANS)
    for (const kind of KINDS)
      for (const home of HOMES)
        for (const membership of MEMBERSHIPS)
          for (const verified of [true, false]) {
            const ws = `ws-${index}`
            const actor = {
              id: `actor-${index}`,
              email: `Actor${index}@Example.com`,
              emailVerified: verified,
            }
            insertWorkspace.run(ws, `Workspace ${index}`, T, plan)
            insertUser.run(
              actor.id,
              actor.email,
              verified ? 1 : 0,
              `Actor ${index}`,
              T,
              T,
              home === 'project workspace' ? ws : 'ws-elsewhere',
              kind === 'human' ? 'human' : 'bot',
              kind === 'stopped bot' ? T : null,
            )
            insertUser.run(
              `creator-${index}`,
              `creator${index}@example.com`,
              1,
              `Creator ${index}`,
              T,
              T,
              ws,
              'human',
              null,
            )
            if (membership)
              insertMember.run(
                ws,
                actor.id,
                membership.role,
                membership.status,
                T,
                T,
              )
            const actorProjects: ProjectCase[] = []
            for (const base of BASES)
              for (const archived of [false, true])
                for (const creator of [true, false])
                  for (const audienceRole of AUDIENCE_ROLES) {
                    const id = `p-${index}-${actorProjects.length}`
                    insertProject.run(
                      id,
                      ws,
                      creator ? actor.id : `creator-${index}`,
                      id,
                      archived ? T : null,
                      T,
                      T,
                      base,
                    )
                    if (audienceRole)
                      insertAudience.run(
                        `${id}-audience`,
                        id,
                        actor.email.toLowerCase(),
                        audienceRole,
                        T,
                        T,
                      )
                    actorProjects.push({
                      id,
                      base,
                      archived,
                      creator,
                      audienceRole,
                    })
                  }
            actors.push({
              index,
              plan,
              kind,
              home,
              membership,
              verified,
              actor,
            })
            projects.set(index, actorProjects)
            index += 1
          }
  sqlite.exec('COMMIT')
  return { actors, projects }
}

function describeCase(actor: ActorCase, project: ProjectCase) {
  const membership = actor.membership
    ? `${actor.membership.status} ${actor.membership.role}`
    : 'no membership'
  return [
    `${actor.kind} from the ${actor.home}`,
    membership,
    `${actor.plan} plan`,
    actor.verified ? 'verified' : 'unverified',
    `${project.base} project`,
    project.archived ? 'archived' : 'unarchived',
    project.creator ? 'creator' : 'not creator',
    `audience ${project.audienceRole ?? 'none'}`,
  ].join(', ')
}

function specRole(actor: ActorCase, project: ProjectCase) {
  return effectiveProjectRole({
    isCreator: project.creator,
    inProjectWorkspace:
      actor.home === 'project workspace' &&
      actor.kind !== 'stopped bot' &&
      actor.membership?.status !== 'removed',
    isActiveWorkspaceAdmin:
      actor.membership?.status === 'active' &&
      actor.membership.role !== 'member',
    workspacePlanTier: planTier(actor.plan),
    baseVisibility: project.base,
    verifiedAudienceRole: actor.verified ? project.audienceRole : null,
  })
}

function rankOf(role: ProjectShareRole | null) {
  return role ? RANK[role] : 0
}

describe('project roles decide project management exactly as the creator, Team admin and manager rules did', () => {
  let db: Kysely<DB>
  let matrix: ReturnType<typeof seedMatrix>

  beforeAll(() => {
    const created = createMigratedInMemoryDb()
    db = created.db
    matrix = seedMatrix(created.sqlite)
  }, 60_000)

  afterAll(async () => {
    await db.destroy()
  })

  test('the matrix covers every combination', () => {
    const projectCount = [...matrix.projects.values()].flat().length
    expect(matrix.actors).toHaveLength(
      PLANS.length * KINDS.length * HOMES.length * MEMBERSHIPS.length * 2,
    )
    expect(projectCount).toBe(
      matrix.actors.length * BASES.length * 2 * 2 * AUDIENCE_ROLES.length,
    )
  })

  test('every manager action, in any archive state, matches managesProjectSql, and the SQL rank matches effectiveProjectRole', async () => {
    const mismatches: string[] = []
    for (const actorCase of matrix.actors) {
      const { actor } = actorCase
      const oldRows = await db
        .selectFrom('artifact_containers as c')
        .select([
          'c.id',
          sql<number>`${oldManagesProjectSql('c', actor)}`.as('manages'),
        ])
        .where('c.workspace_id', '=', `ws-${actorCase.index}`)
        .execute()
      const newRows = await db
        .selectFrom('artifact_containers as c')
        .select([
          'c.id',
          sql<number>`${projectRoleRankSql('c', actor)}`.as('rank'),
          ...MANAGER_ACTIONS.map((action) =>
            sql<number>`${projectActionAllowedSql('c', actor, action)}`.as(
              action,
            ),
          ),
        ])
        .where('c.workspace_id', '=', `ws-${actorCase.index}`)
        .execute()
      const oldById = new Map(oldRows.map((row) => [row.id, row.manages]))
      const newById = new Map(newRows.map((row) => [row.id, row]))
      for (const project of matrix.projects.get(actorCase.index) ?? []) {
        const label = describeCase(actorCase, project)
        const expected = oldById.get(project.id)
        const row = newById.get(project.id) as
          | (Record<ProjectAction, number> & { rank: number })
          | undefined
        if (expected === undefined || row === undefined) {
          mismatches.push(`${label}: project row missing`)
          continue
        }
        for (const action of MANAGER_ACTIONS)
          if (row[action] !== expected)
            mismatches.push(
              `${label}: ${action} was ${expected}, now ${row[action]}`,
            )
        const spec = rankOf(specRole(actorCase, project))
        if (row.rank !== spec)
          mismatches.push(
            `${label}: SQL rank ${row.rank}, effectiveProjectRole rank ${spec}`,
          )
      }
    }
    expect(mismatches).toEqual([])
  }, 60_000)

  test('the unarchived checks behind settings, audience, file deletion and access approval match the old guards', async () => {
    const mismatches: string[] = []
    for (const actorCase of matrix.actors) {
      const { actor } = actorCase
      const ws = `ws-${actorCase.index}`
      const oldRows = await db
        .selectFrom('artifact_containers as c')
        .select([
          'c.id',
          sql<number>`${oldProjectContainerEditAuthoritySql(
            sql.ref('c.workspace_id'),
            sql.ref('c.id'),
            actor,
          )}`.as('edit'),
          sql<number>`${oldApproveProjectGuardSql('c', actor)}`.as(
            'approve_guard',
          ),
        ])
        .where('c.workspace_id', '=', ws)
        .execute()
      const newGuardRows = await db
        .selectFrom('artifact_containers as c')
        .select([
          'c.id',
          sql<number>`(c.archived_at IS NULL AND ${projectActionAllowedSql(
            'c',
            actor,
            'project.approveAccessRequest',
          )})`.as('approve_guard'),
        ])
        .where('c.workspace_id', '=', ws)
        .execute()
      const oldById = new Map(oldRows.map((row) => [row.id, row]))
      const newGuardById = new Map(
        newGuardRows.map((row) => [row.id, row.approve_guard]),
      )
      const projects = matrix.projects.get(actorCase.index) ?? []
      const decisions = await Promise.all(
        projects.map(async (project) => {
          const [edit, deleteOthers, approve] = await Promise.all([
            canEditProjectContainer(db, ws, project.id, actor),
            canActOnUnarchivedProject(
              db,
              ws,
              project.id,
              actor,
              'project.deleteOthersArtifact',
            ),
            canActOnUnarchivedProject(
              db,
              ws,
              project.id,
              actor,
              'project.approveAccessRequest',
            ),
          ])
          return { project, edit, deleteOthers, approve }
        }),
      )
      for (const { project, edit, deleteOthers, approve } of decisions) {
        const label = describeCase(actorCase, project)
        const old = oldById.get(project.id)
        if (!old) {
          mismatches.push(`${label}: project row missing`)
          continue
        }
        const oldEdit = old.edit === 1
        const oldApprove = oldEdit && old.approve_guard === 1
        const newApprove = approve && newGuardById.get(project.id) === 1
        if (edit !== oldEdit)
          mismatches.push(`${label}: edit was ${oldEdit}, now ${edit}`)
        if (deleteOthers !== oldEdit)
          mismatches.push(
            `${label}: delete another poster's file was ${oldEdit}, now ${deleteOthers}`,
          )
        if (newApprove !== oldApprove)
          mismatches.push(
            `${label}: approve was ${oldApprove}, now ${newApprove}`,
          )
      }
    }
    expect(mismatches).toEqual([])
  }, 60_000)

  test('the approval guard now refuses a creator from another workspace, whom the approval check before it already refused', async () => {
    const unexplained: string[] = []
    let outsideCreatorRows = 0
    for (const actorCase of matrix.actors) {
      const rows = await db
        .selectFrom('artifact_containers as c')
        .select([
          'c.id',
          sql<number>`${oldApproveProjectGuardSql('c', actorCase.actor)}`.as(
            'old_guard',
          ),
          sql<number>`${oldProjectContainerEditAuthoritySql(
            sql.ref('c.workspace_id'),
            sql.ref('c.id'),
            actorCase.actor,
          )}`.as('old_check'),
          sql<number>`(c.archived_at IS NULL AND ${projectActionAllowedSql(
            'c',
            actorCase.actor,
            'project.approveAccessRequest',
          )})`.as('new_guard'),
        ])
        .where('c.workspace_id', '=', `ws-${actorCase.index}`)
        .execute()
      const byId = new Map(rows.map((row) => [row.id, row]))
      for (const project of matrix.projects.get(actorCase.index) ?? []) {
        const row = byId.get(project.id)
        if (!row || row.old_guard === row.new_guard) continue
        const outsideCreator =
          project.creator &&
          actorCase.home === 'other workspace' &&
          actorCase.kind !== 'stopped bot' &&
          actorCase.membership?.status !== 'removed'
        if (outsideCreator) outsideCreatorRows += 1
        if (row.new_guard === 1 || row.old_check === 1 || !outsideCreator)
          unexplained.push(describeCase(actorCase, project))
      }
    }
    expect(unexplained).toEqual([])
    expect(outsideCreatorRows).toBeGreaterThan(0)
  }, 60_000)
})
