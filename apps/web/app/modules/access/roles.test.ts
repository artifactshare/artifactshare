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
  projectRoleAllows,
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
const ACTIONS = [
  'project.view',
  'artifact.write',
  'project.post',
  ...MANAGER_ACTIONS,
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

function activeWorkspaceAdmin(actor: ActorCase) {
  return (
    actor.membership?.status === 'active' && actor.membership.role !== 'member'
  )
}

function specRole(actor: ActorCase, project: ProjectCase) {
  return effectiveProjectRole({
    isCreator: project.creator,
    inProjectWorkspace:
      actor.home === 'project workspace' &&
      actor.kind !== 'stopped bot' &&
      actor.membership?.status !== 'removed',
    isHomeWorkspaceAdmin:
      actor.home === 'project workspace' && activeWorkspaceAdmin(actor),
    workspacePlanTier: planTier(actor.plan),
    baseVisibility: project.base,
    verifiedAudienceRole: actor.verified ? project.audienceRole : null,
  })
}

// The old manage rule took a Team admin row in the project workspace without
// asking whether that workspace is the holder's home; every open, list, write
// and post rule asked. No app path writes such a row: granting admin and
// transferring ownership require the home workspace, and every move between
// workspaces removes or deletes the old row.
function adminFromAnotherWorkspace(actor: ActorCase) {
  return (
    actor.home === 'other workspace' &&
    activeWorkspaceAdmin(actor) &&
    actor.plan === 'team'
  )
}

function rankOf(role: ProjectShareRole | null) {
  return role ? RANK[role] : 0
}

function homeWorkspace(actor: ActorCase) {
  return actor.home === 'project workspace'
    ? `ws-${actor.index}`
    : 'ws-elsewhere'
}

describe('project roles decide project management as the creator, Team admin and manager rules did', () => {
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

  function containersOf(actorCase: ActorCase) {
    return db
      .selectFrom('artifact_containers as c')
      .innerJoin('users as actor_row', (join) =>
        join.on('actor_row.id', '=', actorCase.actor.id),
      )
      .where('c.workspace_id', '=', `ws-${actorCase.index}`)
  }

  async function projectRows<Row extends { id: string }>(
    actorCase: ActorCase,
    select: (query: ReturnType<typeof containersOf>) => Promise<Row[]>,
  ) {
    const rows = await select(containersOf(actorCase))
    return new Map(rows.map((row) => [row.id, row]))
  }

  test('the matrix covers every combination', () => {
    const projectCount = [...matrix.projects.values()].flat().length
    expect(matrix.actors).toHaveLength(
      PLANS.length * KINDS.length * HOMES.length * MEMBERSHIPS.length * 2,
    )
    expect(projectCount).toBe(
      matrix.actors.length * BASES.length * 2 * 2 * AUDIENCE_ROLES.length,
    )
  })

  test('every action allows exactly the roles the table names, from session values or from the users row, and the SQL rank matches effectiveProjectRole', async () => {
    const mismatches: string[] = []
    for (const actorCase of matrix.actors) {
      const { actor } = actorCase
      const rows = await projectRows(actorCase, (query) =>
        query
          .select([
            'c.id',
            sql<number>`${projectRoleRankSql('c', actor)}`.as('rank'),
            sql<number>`${projectRoleRankSql('c', { row: 'actor_row' })}`.as(
              'row_rank',
            ),
            ...ACTIONS.flatMap((action) => [
              sql<number>`${projectActionAllowedSql('c', actor, action)}`.as(
                action,
              ),
              sql<number>`${projectActionAllowedSql('c', { row: 'actor_row' }, action)}`.as(
                `row ${action}`,
              ),
            ]),
          ])
          .execute(),
      )
      for (const project of matrix.projects.get(actorCase.index) ?? []) {
        const label = describeCase(actorCase, project)
        const row = rows.get(project.id)
        if (!row) {
          mismatches.push(`${label}: project row missing`)
          continue
        }
        const role = specRole(actorCase, project)
        if (row.rank !== rankOf(role) || row.row_rank !== rankOf(role))
          mismatches.push(
            `${label}: SQL rank ${row.rank}, row rank ${row.row_rank}, effectiveProjectRole rank ${rankOf(role)}`,
          )
        for (const action of ACTIONS) {
          const expected = Number(projectRoleAllows(role, action))
          if (row[action] !== expected || row[`row ${action}`] !== expected)
            mismatches.push(
              `${label}: ${action} ${row[action]}, from the row ${row[`row ${action}`]}, table ${expected}`,
            )
        }
      }
    }
    expect(mismatches).toEqual([])
  }, 120_000)

  test("every manager action matches managesProjectSql, except that a Team admin row outside the holder's home workspace no longer makes a manager", async () => {
    const unexplained: string[] = []
    let adminRows = 0
    for (const actorCase of matrix.actors) {
      const { actor } = actorCase
      const rows = await projectRows(actorCase, (query) =>
        query
          .select([
            'c.id',
            sql<number>`${oldManagesProjectSql('c', actor)}`.as('manages'),
            ...MANAGER_ACTIONS.map((action) =>
              sql<number>`${projectActionAllowedSql('c', actor, action)}`.as(
                action,
              ),
            ),
          ])
          .execute(),
      )
      for (const project of matrix.projects.get(actorCase.index) ?? []) {
        const row = rows.get(project.id)
        const label = describeCase(actorCase, project)
        if (!row) {
          unexplained.push(`${label}: project row missing`)
          continue
        }
        const changed = MANAGER_ACTIONS.filter(
          (action) => row[action] !== row.manages,
        )
        if (changed.length === 0) continue
        if (adminFromAnotherWorkspace(actorCase) && row.manages === 1) {
          adminRows += 1
          continue
        }
        unexplained.push(`${label}: ${changed.join(', ')} changed`)
      }
    }
    expect(unexplained).toEqual([])
    expect(adminRows).toBe(
      matrix.actors.filter(adminFromAnotherWorkspace).length *
        BASES.length *
        2 *
        2 *
        AUDIENCE_ROLES.length,
    )
  }, 60_000)

  test("the unarchived checks behind settings, audience, file deletion and access approval match the old guards from the session workspace, and from the project workspace except for a Team admin row outside the holder's home", async () => {
    const unexplained: string[] = []
    for (const actorCase of matrix.actors) {
      const { actor } = actorCase
      const projects = matrix.projects.get(actorCase.index) ?? []
      for (const workspaceId of [
        `ws-${actorCase.index}`,
        homeWorkspace(actorCase),
      ]) {
        const old = await projectRows(actorCase, (query) =>
          query
            .select([
              'c.id',
              sql<number>`${oldProjectContainerEditAuthoritySql(
                workspaceId,
                sql.ref('c.id'),
                actor,
              )}`.as('edit'),
              sql<number>`${oldApproveProjectGuardSql('c', actor)}`.as(
                'approve_guard',
              ),
              sql<number>`(c.archived_at IS NULL AND ${projectActionAllowedSql(
                'c',
                actor,
                'project.approveAccessRequest',
              )})`.as('new_approve_guard'),
            ])
            .execute(),
        )
        const decisions = await Promise.all(
          projects.map(async (project) => {
            const [edit, deleteOthers, approve] = await Promise.all([
              canEditProjectContainer(db, workspaceId, project.id, actor),
              canActOnUnarchivedProject(
                db,
                workspaceId,
                project.id,
                actor,
                'project.deleteOthersArtifact',
              ),
              canActOnUnarchivedProject(
                db,
                workspaceId,
                project.id,
                actor,
                'project.approveAccessRequest',
              ),
            ])
            return { project, edit, deleteOthers, approve }
          }),
        )
        for (const { project, edit, deleteOthers, approve } of decisions) {
          const label = `${describeCase(actorCase, project)}, checked in ${workspaceId}`
          const row = old.get(project.id)
          if (!row) {
            unexplained.push(`${label}: project row missing`)
            continue
          }
          const oldEdit = row.edit === 1
          const oldApprove = oldEdit && row.approve_guard === 1
          const newApprove = approve && row.new_approve_guard === 1
          if (
            edit === oldEdit &&
            deleteOthers === oldEdit &&
            newApprove === oldApprove
          )
            continue
          if (
            workspaceId !== homeWorkspace(actorCase) &&
            adminFromAnotherWorkspace(actorCase) &&
            oldEdit &&
            !edit &&
            !deleteOthers &&
            !newApprove
          )
            continue
          unexplained.push(
            `${label}: edit ${oldEdit} -> ${edit}, delete another poster's file ${oldEdit} -> ${deleteOthers}, approve ${oldApprove} -> ${newApprove}`,
          )
        }
      }
    }
    expect(unexplained).toEqual([])
  }, 120_000)

  test('the approval guard now refuses a creator from another workspace, whom the approval check before it already refused', async () => {
    const unexplained: string[] = []
    let outsideCreatorRows = 0
    for (const actorCase of matrix.actors) {
      const rows = await projectRows(actorCase, (query) =>
        query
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
          .execute(),
      )
      for (const project of matrix.projects.get(actorCase.index) ?? []) {
        const row = rows.get(project.id)
        if (!row || row.old_guard === row.new_guard) continue
        if (adminFromAnotherWorkspace(actorCase)) continue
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
