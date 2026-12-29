import { DatabaseSync } from 'node:sqlite'
import { sql, type Kysely, type RawBuilder } from 'kysely'
import { afterAll, beforeAll, describe, expect, test, vi } from 'vitest'
import { normalizeGrantEmail } from '~/lib/grant-emails'
import { lowerEmail } from '~/lib/grant-emails.server'
import { linkExpiryShape } from '~/lib/link-expiry-sql'
import type { ProjectShareRole } from '~/lib/shareable-types'
import {
  CONTAINERS,
  describeCase as describeFileCase,
  NOW as FILE_NOW,
  seedAccessMatrix,
  VIEWERS,
} from '~/test/access-matrix-fixture'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'
import {
  activeWorkspaceAdminSql,
  isHomeWorkspaceAdmin,
} from './workspace-admin'
import { workspaceAccessRevokedSql } from './revocation'
import { grantMatchEmail } from '~/services/access.server'
import {
  bindAllowedIds,
  SearchCapacityError,
} from '~/services/search-index/query'
import {
  LOCAL_VISIBILITY_SCHEMA,
  visibilityPredicate,
  type SearchVisibility,
} from '~/services/search-index/visibility'
import { canEditProjectContainer } from '~/modules/organize'
import { canActOnUnarchivedProject } from './roles'
import {
  anonymousLinkAllowedSql,
  canListSql,
  canOpenSql,
  isActiveShareableOwner,
  isWorkspaceAccessRevoked,
  projectAccessAllowedSql,
} from './facts'
import { findWritableShareable, writableShareableSql } from './write'
import { projectPlacementSql } from './placement'
import { explicitRoleProjectIdsSql } from './agent'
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
const WORKSPACE_DEFAULT_ROLES = ['contributor', 'viewer'] as const
const AUDIENCE_ROLES = [null, 'viewer', 'contributor', 'manager'] as const
const MANAGER_ACTIONS = [
  'project.edit',
  'project.archive',
  'project.delete',
  'project.deleteOthersArtifact',
  'project.changeOthersAudience',
  'project.approveAccessRequest',
  'project.bots.manage',
] as const satisfies readonly ProjectAction[]
const ACTIONS = [
  'project.view',
  'artifact.write',
  'project.post',
  ...MANAGER_ACTIONS,
] as const satisfies readonly ProjectAction[]
function oldProjectAccessAllowedSql(
  containerAlias: string,
  viewerAlias: string,
) {
  const container = (column: string) => sql.ref(`${containerAlias}.${column}`)
  const viewer = (column: string) => sql.ref(`${viewerAlias}.${column}`)
  return sql<boolean>`(
    ${viewer('id')} IS NOT NULL
    AND ${container('kind')} = 'project'
    AND (
      (
        ${viewer('workspace_id')} = ${container('workspace_id')}
        AND (
          (
            NOT ${workspaceAccessRevokedSql(
              container('workspace_id'),
              viewer('id'),
            )}
            AND (
              ${container('base_visibility')} = 'workspace'
              OR ${container('created_by_id')} = ${viewer('id')}
            )
          )
          OR ${activeWorkspaceAdminSql({
            workspaceId: container('workspace_id'),
            userId: viewer('id'),
          })}
          OR (
            ${viewer('email_verified')} = 1
            AND EXISTS (
              SELECT 1
              FROM project_share_defaults access_allowed_psd
              WHERE access_allowed_psd.project_container_id = ${container('id')}
                AND ${lowerEmail('access_allowed_psd.email')} = ${lowerEmail(
                  `${viewerAlias}.email`,
                )}
            )
          )
        )
      )
      OR (
        ${viewer('workspace_id')} <> ${container('workspace_id')}
        AND ${container('archived_at')} IS NULL
        AND ${viewer('email_verified')} = 1
        AND EXISTS (
          SELECT 1
          FROM project_share_defaults access_allowed_psd
          WHERE access_allowed_psd.project_container_id = ${container('id')}
            AND ${lowerEmail('access_allowed_psd.email')} = ${lowerEmail(
              `${viewerAlias}.email`,
            )}
        )
      )
    )
  )`
}

type SessionActor = Actor & { workspaceId: string }

function oldVisibleProjectContainerToViewerSql(user: SessionActor) {
  const workspaceAccessRevoked = workspaceAccessRevokedSql(
    sql.ref('c.workspace_id'),
    user.id,
  )
  return sql<boolean>`(
    c.archived_at IS NULL
    AND (
      (
        c.workspace_id = ${user.workspaceId}
        AND (
          (
            NOT ${workspaceAccessRevoked}
            AND (
              c.base_visibility = 'workspace'
              OR c.created_by_id = ${user.id}
            )
          )
          OR EXISTS (
            SELECT 1 FROM project_share_defaults d
            WHERE d.project_container_id = c.id
              AND ${lowerEmail('d.email')} = ${grantMatchEmail(user)}
          )
          OR ${activeWorkspaceAdminSql({
            workspaceId: sql.ref('c.workspace_id'),
            userId: user.id,
          })}
        )
      )
      OR (
        c.workspace_id <> ${user.workspaceId}
        AND EXISTS (
          SELECT 1 FROM project_share_defaults d
          WHERE d.project_container_id = c.id
            AND ${lowerEmail('d.email')} = ${grantMatchEmail(user)}
        )
      )
    )
  )`
}

function oldJoinedProjectMenuSql(user: SessionActor) {
  const email = grantMatchEmail(user)
  const workspaceAccessRevoked = workspaceAccessRevokedSql(
    sql.ref('c.workspace_id'),
    user.id,
  )
  return sql<boolean>`(
    c.archived_at IS NULL
    AND (
      (
        c.workspace_id = ${user.workspaceId}
        AND (
          NOT ${workspaceAccessRevoked} AND (c.base_visibility = 'workspace' OR c.created_by_id = ${user.id})
          OR exists(select 1 from project_share_defaults d where d.project_container_id=c.id and lower(d.email)=${email})
          OR exists(select 1 from workspace_members wm where wm.workspace_id=c.workspace_id and wm.user_id=${user.id} and wm.role in ('owner','admin') and wm.status='active')
        )
      )
      OR (
        c.workspace_id != ${user.workspaceId}
        AND exists(select 1 from project_share_defaults d where d.project_container_id=c.id and lower(d.email)=${email})
      )
    )
  )`
}

// participantsWithAccessQuery joined the participant as u and compared
// pm.user_id, which is u.id; here the participant is actor_row.
function oldParticipantWithAccessSql() {
  return sql<boolean>`(
    (actor_row.workspace_id = c.workspace_id AND (
      (
        NOT ${workspaceAccessRevokedSql(
          sql.ref('c.workspace_id'),
          sql.ref('actor_row.id'),
        )}
        AND (
          c.base_visibility = 'workspace'
          OR actor_row.id = c.created_by_id
        )
      )
      OR exists(select 1 from project_share_defaults d where d.project_container_id=c.id and lower(d.email)=lower(actor_row.email) and actor_row.email_verified = 1)
      OR exists(select 1 from workspace_members wm where wm.workspace_id=c.workspace_id and wm.user_id=actor_row.id and wm.role in ('owner','admin') and wm.status='active')
    ))
    OR (actor_row.workspace_id <> c.workspace_id AND actor_row.email_verified = 1
      AND exists(select 1 from project_share_defaults d where d.project_container_id=c.id and lower(d.email)=lower(actor_row.email)))
  )`
}

function oldOpenOrListSql(
  input: { viewerUserId: string | null; now: string },
  listing: boolean,
) {
  const linkHolder = listing
    ? sql<boolean>`EXISTS (
        SELECT 1
        FROM users list_viewer
        WHERE list_viewer.id = ${input.viewerUserId}
          AND list_viewer.workspace_id = shareables.workspace_id
          AND NOT ${workspaceAccessRevokedSql(
            sql.ref('shareables.workspace_id'),
            sql.ref('list_viewer.id'),
          )}
      )`
    : sql<boolean>`1 = 1`
  const teamAdmin = (workspace: ReturnType<typeof sql.ref>) => sql<boolean>`(
    open_viewer.workspace_id = ${workspace}
    AND ${activeWorkspaceAdminSql({
      workspaceId: workspace,
      userId: sql.ref('open_viewer.id'),
    })}
  )`
  return sql<boolean>`(
    COALESCE(${anonymousLinkAllowedSql(input.now)} AND ${linkHolder}, 0)
    OR EXISTS (
      SELECT 1
      FROM users open_viewer
      LEFT JOIN artifact_containers open_container
        ON open_container.id = shareables.container_id
        AND open_container.kind = 'project'
      WHERE open_viewer.id = ${input.viewerUserId}
        AND (
          (
            NOT ${workspaceAccessRevokedSql(
              sql.ref('shareables.workspace_id'),
              sql.ref('open_viewer.id'),
            )}
            AND (
              shareables.owner_user_id = open_viewer.id
              OR (
                open_viewer.workspace_id = shareables.workspace_id
                AND (
                  shareables.visibility = 'workspace'
                  OR (
                    shareables.visibility = 'project'
                    AND open_container.base_visibility = 'workspace'
                  )
                )
              )
              OR (
                shareables.visibility = 'project'
                AND open_container.created_by_id = open_viewer.id
                AND open_container.workspace_id = open_viewer.workspace_id
              )
            )
          )
          OR (
            shareables.visibility = 'link'
            AND ${teamAdmin(sql.ref('shareables.workspace_id'))}
          )
          OR (
            shareables.visibility = 'project'
            AND ${teamAdmin(sql.ref('open_container.workspace_id'))}
          )
          OR (
            open_viewer.email_verified = 1
            AND (
              EXISTS (
                SELECT 1
                FROM shareable_grants open_grant
                WHERE open_grant.shareable_id = shareables.id
                  AND ${lowerEmail('open_grant.granted_email')} = ${lowerEmail(
                    'open_viewer.email',
                  )}
              )
              OR (
                shareables.visibility = 'project'
                AND EXISTS (
                  SELECT 1
                  FROM project_share_defaults open_audience
                  WHERE open_audience.project_container_id = open_container.id
                    AND ${lowerEmail('open_audience.email')} = ${lowerEmail(
                      'open_viewer.email',
                    )}
                )
              )
            )
          )
        )
    )
  )`
}

type Writer = {
  id: string
  workspaceId: string
  email?: string | null
  emailVerified?: boolean
}

function oldWritableShareableSql(user: Writer): RawBuilder<boolean> {
  const verifiedEmail = user.emailVerified
    ? (user.email?.toLowerCase() ?? '')
    : ''
  const workspaceAccessRevoked = workspaceAccessRevokedSql(
    sql.ref('shareables.workspace_id'),
    user.id,
  )
  return sql<boolean>`
    ((shareables.owner_user_id = ${user.id}
      AND NOT ${workspaceAccessRevoked})
    OR (
      shareables.workspace_id = ${user.workspaceId}
      AND EXISTS (
        SELECT 1 FROM workspace_members writable_member
        JOIN users writable_user ON writable_user.id = writable_member.user_id
        WHERE writable_member.workspace_id = shareables.workspace_id
          AND writable_member.user_id = ${user.id}
          AND writable_member.status = 'active'
          AND writable_user.kind = 'human'
      )
      AND (
        (
          shareables.visibility = 'workspace'
          AND NOT ${workspaceAccessRevoked}
          AND NOT EXISTS (
            SELECT 1 FROM artifact_containers archived_project
            WHERE archived_project.id = shareables.container_id
              AND archived_project.kind = 'project'
              AND archived_project.archived_at IS NOT NULL
          )
        )
        OR (
          shareables.visibility = 'project'
          AND EXISTS (
            SELECT 1 FROM artifact_containers writable_project
            WHERE writable_project.id = shareables.container_id
              AND writable_project.kind = 'project'
              AND writable_project.archived_at IS NULL
              AND (
                (
                  NOT ${workspaceAccessRevoked}
                  AND (
                    writable_project.base_visibility = 'workspace'
                    OR writable_project.created_by_id = ${user.id}
                  )
                )
                OR ${activeWorkspaceAdminSql({
                  workspaceId: sql.ref('shareables.workspace_id'),
                  userId: user.id,
                })}
                OR EXISTS (
                  SELECT 1 FROM project_share_defaults writable_grant
                  WHERE writable_grant.project_container_id = writable_project.id
                    AND lower(writable_grant.email) = ${verifiedEmail}
                    AND ${verifiedEmail} <> ''
                )
              )
          )
        )
      )
    ))`
}

// lookupWritableShareable without an agent or publisher authority, whose
// branches this change leaves alone.
async function oldLookupWritableShareable(
  db: Kysely<DB>,
  user: Writer,
  shareableId: string,
) {
  const shareable = await db
    .selectFrom('shareables')
    .leftJoin('artifact_containers as c', 'c.id', 'shareables.container_id')
    .select([
      'shareables.id',
      'shareables.workspace_id',
      'shareables.owner_user_id',
      'shareables.visibility',
      'shareables.container_id',
      'c.kind as container_kind',
      'c.base_visibility as container_base_visibility',
      'c.created_by_id as container_created_by_id',
      'c.archived_at as container_archived_at',
    ])
    .where('shareables.id', '=', shareableId)
    .executeTakeFirst()
  if (!shareable) return null
  if (await isActiveShareableOwner(db, shareable, user.id)) {
    return shareable
  }
  if (user.workspaceId !== shareable.workspace_id) return null

  const member = await db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .select('workspace_members.user_id')
    .where('workspace_members.workspace_id', '=', shareable.workspace_id)
    .where('workspace_members.user_id', '=', user.id)
    .where('workspace_members.status', '=', 'active')
    .where('users.kind', '=', 'human')
    .executeTakeFirst()
  if (!member) return null
  const workspaceAccessRevoked = await isWorkspaceAccessRevoked(
    db,
    shareable.workspace_id,
    user.id,
  )
  if (
    shareable.visibility === 'workspace' &&
    !workspaceAccessRevoked &&
    (shareable.container_kind !== 'project' ||
      shareable.container_archived_at === null)
  )
    return shareable
  if (
    shareable.visibility !== 'project' ||
    shareable.container_kind !== 'project' ||
    shareable.container_archived_at !== null
  ) {
    return null
  }
  if (
    (!workspaceAccessRevoked &&
      (shareable.container_base_visibility === 'workspace' ||
        shareable.container_created_by_id === user.id)) ||
    (await isHomeWorkspaceAdmin(db, user, shareable.workspace_id))
  ) {
    return shareable
  }
  if (!user.email || !user.emailVerified) return null
  const projectMember = await db
    .selectFrom('project_share_defaults')
    .select('id')
    .where('project_container_id', '=', shareable.container_id!)
    .where(lowerEmail('email'), '=', user.email.toLowerCase())
    .executeTakeFirst()
  return projectMember ? shareable : null
}

function oldProjectPlacementSql(
  user: { id: string; workspaceId: string },
  projectId: string | RawBuilder<unknown>,
  restrictedAgent = false,
): RawBuilder<boolean> {
  return sql<boolean>`EXISTS (
    SELECT 1 FROM artifact_containers placement_project
    JOIN users placement_user ON placement_user.id = ${user.id}
    WHERE placement_project.id = ${projectId}
      AND placement_project.kind = 'project'
      AND placement_project.archived_at IS NULL
      AND NOT ${workspaceAccessRevokedSql(sql.ref('placement_project.workspace_id'), user.id)}
      AND placement_project.workspace_id = ${user.workspaceId}
      AND (
        placement_user.workspace_id = placement_project.workspace_id
        OR EXISTS (SELECT 1 FROM workspace_members placement_member
          WHERE placement_member.workspace_id = placement_project.workspace_id
            AND placement_member.user_id = placement_user.id AND placement_member.status = 'active')
      )
      AND (
        placement_project.base_visibility = 'workspace'
        OR (${restrictedAgent ? 0 : 1} AND placement_user.kind = 'human' AND (
          placement_project.created_by_id = placement_user.id
          OR ${activeWorkspaceAdminSql({
            workspaceId: sql.ref('placement_project.workspace_id'),
            userId: sql.ref('placement_user.id'),
          })}
        ))
        OR (placement_user.email_verified = 1 AND EXISTS (
          SELECT 1 FROM project_share_defaults placement_grant
          WHERE placement_grant.project_container_id = placement_project.id
            AND ${lowerEmail('placement_grant.email')} = ${lowerEmail('placement_user.email')}
            AND placement_grant.role IN ('contributor', 'manager')
        ))
      )
  )`
}

function oldVisibilityPredicate(input: SearchVisibility) {
  if (input.protocol !== 2) throw new SearchCapacityError()
  const bindings: Array<string | number> = []
  const value = (v: string | number) => {
    bindings.push(v)
    return '?'
  }
  const member = (column: string, ids: string[]) =>
    '(' +
    bindAllowedIds(ids)
      .map(
        (json) => `${column} IN (SELECT value FROM json_each(${value(json)}))`,
      )
      .join(' OR ') +
    ')'
  const identity = () => value(Number(input.identity))
  const ownWorkspace = () => value(Number(input.ownWorkspace))
  const teamAdmin = () => value(Number(input.teamAdmin))
  let predicate = `(${member('p.id', input.grants)}
    OR (${identity()}=1 AND (p.owner=${value(input.actor)} OR (${ownWorkspace()}=1 AND p.visibility='workspace')))
    OR (p.visibility='project' AND c.kind='project' AND (${member('c.id', input.defaults)}
      OR ${teamAdmin()}=1
      OR (${identity()}=1 AND ${ownWorkspace()}=1 AND (c.base='workspace' OR c.creator=${value(input.actor)}))))
    OR (p.visibility='link' AND (${teamAdmin()}=1 OR (((${identity()}=1 AND ${ownWorkspace()}=1) OR ${member(
      'p.id',
      input.recency.map((r) => r.id),
    )}) AND p.suspended IS NULL
      AND (p.expires IS NULL OR (${linkExpiryShape(String.raw, 'p.expires')}
        AND julianday(p.expires)>julianday(${value(input.now)}))) AND w.links=1))))`
  if (!input.includeArchived)
    predicate += " AND (c.kind IS NOT 'project' OR c.archived IS NULL)"
  if (input.home) predicate += " AND c.kind='inbox'"
  if (input.agent)
    predicate += ` AND ${ownWorkspace()}=1 AND c.kind='project' AND c.archived IS NULL AND
    (p.visibility='workspace' OR (p.visibility='project' AND (c.base='workspace' OR ${member('c.id', input.defaults)})))`
  if (input.viewed) {
    const eligible = input.recency.filter(
      (r) =>
        r.at !== null &&
        (!input.viewed?.from || r.at >= input.viewed.from) &&
        (!input.viewed?.to || r.at < input.viewed.to),
    )
    predicate += ` AND ${member(
      'p.id',
      eligible.map((r) => r.id),
    )}`
  }
  if (bindings.length > 80) throw new SearchCapacityError()
  return {
    sql: `EXISTS (SELECT 1 FROM file_policy p LEFT JOIN container_policy c ON c.id=p.container LEFT JOIN workspace_policy w ON w.singleton=1 WHERE p.id=d.shareable AND (${predicate}))
      OR NOT EXISTS (SELECT 1 FROM file_policy p LEFT JOIN container_policy c ON c.id=p.container JOIN workspace_policy w ON w.singleton=1 WHERE p.id=d.shareable AND (p.container IS NULL OR c.id IS NOT NULL))`,
    bindings,
  }
}

const RANK = { viewer: 1, contributor: 2, manager: 3 } as const
const PROJECTS_PER_ACTOR =
  BASES.length * WORKSPACE_DEFAULT_ROLES.length * 2 * 2 * AUDIENCE_ROLES.length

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
  workspaceDefaultRole: (typeof WORKSPACE_DEFAULT_ROLES)[number]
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
       archived_at, created_at, updated_at, base_visibility, workspace_default_role)
     VALUES (?, ?, 'project', ?, ?, ?, ?, ?, ?, ?)`,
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
              for (const workspaceDefaultRole of WORKSPACE_DEFAULT_ROLES)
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
                        workspaceDefaultRole,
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
                        workspaceDefaultRole,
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
    `workspace default ${project.workspaceDefaultRole}`,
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

// workspaceAccessRevokedSql: removed from the project workspace, or a stopped
// bot. The matrix puts every membership row in the project workspace.
function revoked(actor: ActorCase) {
  return actor.kind === 'stopped bot' || actor.membership?.status === 'removed'
}

function roleFacts(actor: ActorCase, project: ProjectCase) {
  return {
    isCreator: project.creator,
    inProjectWorkspace: actor.home === 'project workspace',
    workspaceAccessRevoked: revoked(actor),
    isHomeWorkspaceAdmin:
      actor.home === 'project workspace' && activeWorkspaceAdmin(actor),
    baseVisibility: project.base,
    workspaceDefaultRole: project.workspaceDefaultRole,
    actorKind: actor.kind === 'human' ? ('human' as const) : ('bot' as const),
    verifiedAudienceRole: actor.verified ? project.audienceRole : null,
  }
}

function specRole(actor: ActorCase, project: ProjectCase) {
  return effectiveProjectRole(roleFacts(actor, project))
}

// Placement passes the creator and admin rungs only for a human holding an
// unrestricted credential.
function postingRole(
  actor: ActorCase,
  project: ProjectCase,
  restrictedAgent: boolean,
) {
  const facts = roleFacts(actor, project)
  const creatorAndAdmin = actor.kind === 'human' && !restrictedAgent
  return effectiveProjectRole({
    ...facts,
    isCreator: facts.isCreator && creatorAndAdmin,
    isHomeWorkspaceAdmin: facts.isHomeWorkspaceAdmin && creatorAndAdmin,
  })
}

// A revoked actor has no project role, and neither does a bot that holds no
// explicit role in a workspace project, so an old rule that let either in is
// the kind of row allowed to turn from allowed to refused.
function lostToRevocation(actor: ActorCase, before: unknown, after: unknown) {
  return revoked(actor) && Boolean(before) && !after
}

function lostToBotDefaultRole(
  actor: ActorCase,
  project: ProjectCase,
  before: unknown,
  after: unknown,
) {
  return (
    actor.kind !== 'human' &&
    project.base === 'workspace' &&
    Boolean(before) &&
    !after
  )
}

// The old manage rule took an admin row in the project workspace without
// asking whether that workspace is the holder's home; every open, list, write
// and post rule asked. No app path writes such a row: granting admin and
// transferring ownership require the home workspace, and every move between
// workspaces removes or deletes the old row.
function adminFromAnotherWorkspace(actor: ActorCase) {
  return actor.home === 'other workspace' && activeWorkspaceAdmin(actor)
}

// Only a stopped bot is both revoked and an active admin, and no app path gives
// a bot an admin row. The old manage rule did not ask whether the bot stopped.
function revokedHomeAdmin(actor: ActorCase) {
  return (
    revoked(actor) &&
    actor.home === 'project workspace' &&
    activeWorkspaceAdmin(actor)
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

describe('project roles decide project access as the old rules did', () => {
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
    expect(projectCount).toBe(matrix.actors.length * PROJECTS_PER_ACTOR)
  })

  test("a viewer only views; writing to another poster's file takes a contributor, as posting does", () => {
    const lowestRole = {
      'project.view': 'viewer',
      'artifact.write': 'contributor',
      'project.post': 'contributor',
      'project.edit': 'manager',
      'project.archive': 'manager',
      'project.delete': 'manager',
      'project.deleteOthersArtifact': 'manager',
      'project.changeOthersAudience': 'manager',
      'project.approveAccessRequest': 'manager',
      'project.bots.manage': 'manager',
    } as const satisfies Record<(typeof ACTIONS)[number], ProjectShareRole>
    for (const action of ACTIONS)
      for (const role of AUDIENCE_ROLES)
        expect(projectRoleAllows(role, action), `${role} ${action}`).toBe(
          role !== null && RANK[role] >= RANK[lowestRole[action]],
        )
  })

  test('a revoked actor has no role, whatever audience row, creator or admin row they hold', () => {
    const facts = {
      isCreator: true,
      inProjectWorkspace: true,
      workspaceAccessRevoked: true,
      isHomeWorkspaceAdmin: true,
      baseVisibility: 'workspace',
      workspaceDefaultRole: 'contributor',
      actorKind: 'human',
      verifiedAudienceRole: 'manager',
    } as const
    const outsideAudience = {
      ...facts,
      isCreator: false,
      inProjectWorkspace: false,
      isHomeWorkspaceAdmin: false,
      verifiedAudienceRole: 'viewer',
    } as const
    const restored = { ...facts, workspaceAccessRevoked: false }
    const restoredOutside = {
      ...outsideAudience,
      workspaceAccessRevoked: false,
    }
    expect(effectiveProjectRole(facts)).toBeNull()
    expect(effectiveProjectRole(outsideAudience)).toBeNull()
    expect(effectiveProjectRole(restored)).toBe('manager')
    expect(effectiveProjectRole(restoredOutside)).toBe('viewer')
  })

  test('the workspace plan never changes a project role', async () => {
    const ranksByCase = new Map<string, string[]>()
    for (const actorCase of matrix.actors) {
      const rows = await projectRows(actorCase, (query) =>
        query
          .select([
            'c.id',
            sql<number>`${projectRoleRankSql('c', actorCase.actor)}`.as('rank'),
          ])
          .execute(),
      )
      for (const project of matrix.projects.get(actorCase.index) ?? []) {
        const label = describeCase(actorCase, project).replace(
          `${actorCase.plan} plan, `,
          '',
        )
        const ranks = ranksByCase.get(label) ?? []
        ranks.push(`${actorCase.plan} ${rows.get(project.id)?.rank}`)
        ranksByCase.set(label, ranks)
      }
    }
    const changed = [...ranksByCase]
      .filter(
        ([, ranks]) =>
          new Set(ranks.map((entry) => entry.split(' ')[1])).size !== 1,
      )
      .map(([label, ranks]) => `${label}: ${ranks.join(', ')}`)
    expect(changed).toEqual([])
    expect(
      [...ranksByCase.values()].every((ranks) => ranks.length === PLANS.length),
    ).toBe(true)
  }, 60_000)

  test('on a workspace project whose members only view, a member without a Can post row views, while the audience, creator and admin keep their role', () => {
    const member = {
      isCreator: false,
      inProjectWorkspace: true,
      workspaceAccessRevoked: false,
      isHomeWorkspaceAdmin: false,
      baseVisibility: 'workspace',
      workspaceDefaultRole: 'viewer',
      actorKind: 'human',
      verifiedAudienceRole: null,
    } as const
    expect(
      effectiveProjectRole({ ...member, workspaceDefaultRole: 'contributor' }),
    ).toBe('contributor')
    expect(effectiveProjectRole(member)).toBe('viewer')
    expect(
      effectiveProjectRole({ ...member, verifiedAudienceRole: 'contributor' }),
    ).toBe('contributor')
    expect(effectiveProjectRole({ ...member, isCreator: true })).toBe('manager')
    expect(
      effectiveProjectRole({ ...member, isHomeWorkspaceAdmin: true }),
    ).toBe('manager')
    expect(
      effectiveProjectRole({ ...member, baseVisibility: 'private' }),
    ).toBeNull()
  })

  test('a bot holds only the roles it was given, never the workspace default, on the facts and in SQL', async () => {
    const bot = {
      isCreator: false,
      inProjectWorkspace: true,
      workspaceAccessRevoked: false,
      isHomeWorkspaceAdmin: false,
      baseVisibility: 'workspace',
      workspaceDefaultRole: 'contributor',
      actorKind: 'bot',
      verifiedAudienceRole: null,
    } as const
    expect(effectiveProjectRole(bot)).toBeNull()
    expect(
      effectiveProjectRole({ ...bot, verifiedAudienceRole: 'viewer' }),
    ).toBe('viewer')
    expect(
      effectiveProjectRole({ ...bot, verifiedAudienceRole: 'contributor' }),
    ).toBe('contributor')
    expect(effectiveProjectRole({ ...bot, isCreator: true })).toBe('manager')

    const openToTheWorkspace = matrix.actors.flatMap((actorCase) =>
      actorCase.kind === 'bot' &&
      actorCase.home === 'project workspace' &&
      actorCase.membership === null
        ? (matrix.projects.get(actorCase.index) ?? [])
            .filter(
              (project) =>
                project.base === 'workspace' &&
                project.workspaceDefaultRole === 'contributor' &&
                !project.archived &&
                !project.creator &&
                project.audienceRole === null,
            )
            .map((project) => ({ actorCase, project }))
        : [],
    )
    expect(openToTheWorkspace.length).toBeGreaterThan(0)
    const ranks: string[] = []
    for (const { actorCase, project } of openToTheWorkspace) {
      const rows = await projectRows(actorCase, (query) =>
        query
          .select([
            'c.id',
            sql<number>`${projectRoleRankSql('c', actorCase.actor)}`.as('rank'),
            sql<number>`${projectRoleRankSql('c', { row: 'actor_row' })}`.as(
              'row_rank',
            ),
          ])
          .execute(),
      )
      const row = rows.get(project.id)
      if (row?.rank !== 0 || row.row_rank !== 0)
        ranks.push(
          `${describeCase(actorCase, project)}: ${row?.rank}, from the row ${row?.row_rank}`,
        )
    }
    expect(ranks).toEqual([])
  }, 60_000)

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

  test('the projects where a bot holds an explicit role cover every project the role table lets it view', async () => {
    const missing: string[] = []
    for (const actorCase of matrix.actors) {
      if (actorCase.kind === 'human') continue
      const rows = await projectRows(actorCase, (query) =>
        query
          .select([
            'c.id',
            sql<number>`${projectActionAllowedSql('c', { row: 'actor_row' }, 'project.view')}`.as(
              'view',
            ),
            sql<number>`c.id IN ${explicitRoleProjectIdsSql(`ws-${actorCase.index}`, actorCase.actor.id)}`.as(
              'candidate',
            ),
          ])
          .execute(),
      )
      for (const project of matrix.projects.get(actorCase.index) ?? []) {
        const row = rows.get(project.id)
        if (row?.view === 1 && row.candidate !== 1)
          missing.push(describeCase(actorCase, project))
      }
    }
    expect(missing).toEqual([])
  }, 60_000)

  test("every manager action matches managesProjectSql, except that an admin row outside the holder's home workspace no longer makes a manager, and neither does one a revoked actor holds", async () => {
    const unexplained: string[] = []
    let adminRows = 0
    let revokedRows = 0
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
        if (
          changed.every((action) =>
            lostToRevocation(actorCase, row.manages, row[action]),
          )
        ) {
          revokedRows += 1
          continue
        }
        unexplained.push(`${label}: ${changed.join(', ')} changed`)
      }
    }
    expect(unexplained).toEqual([])
    expect(adminRows).toBe(
      matrix.actors.filter(adminFromAnotherWorkspace).length *
        PROJECTS_PER_ACTOR,
    )
    expect(revokedRows).toBe(
      matrix.actors.filter(revokedHomeAdmin).length * PROJECTS_PER_ACTOR,
    )
  }, 60_000)

  test("the unarchived checks behind settings, audience, file deletion and access approval match the old guards from the session workspace, and from the project workspace except for an admin row outside the holder's home, and refuse a revoked admin", async () => {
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
            (revokedHomeAdmin(actorCase) ||
              (workspaceId !== homeWorkspace(actorCase) &&
                adminFromAnotherWorkspace(actorCase))) &&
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

  test('the approval guard now refuses a creator from another workspace, whom the approval check before it already refused, and a revoked admin', async () => {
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
        if (
          revokedHomeAdmin(actorCase) &&
          lostToRevocation(actorCase, row.old_guard, row.new_guard)
        )
          continue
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

  test('the project list, join, joined-project menu and participant rules decide every row as before, except that a revoked actor and a bot without an explicit role no longer get in', async () => {
    const mismatches: string[] = []
    const revokedAudienceRules = new Set<string>()
    const botDefaultRoleRules = new Set<string>()
    for (const actorCase of matrix.actors) {
      const { actor } = actorCase
      const session = { ...actor, workspaceId: homeWorkspace(actorCase) }
      const rows = await projectRows(actorCase, (query) =>
        query
          .select([
            'c.id',
            sql<number>`${oldProjectAccessAllowedSql('c', 'actor_row')}`.as(
              'old_list',
            ),
            sql<number>`${projectAccessAllowedSql('c', 'actor_row')}`.as(
              'list',
            ),
            sql<number>`${oldVisibleProjectContainerToViewerSql(session)}`.as(
              'old_join',
            ),
            sql<number>`${oldJoinedProjectMenuSql(session)}`.as('old_menu'),
            sql<number>`(c.archived_at IS NULL AND ${projectActionAllowedSql(
              'c',
              actor,
              'project.view',
            )})`.as('join'),
            sql<number>`${oldParticipantWithAccessSql()}`.as('old_participant'),
            sql<number>`${projectActionAllowedSql(
              'c',
              { row: 'actor_row' },
              'project.view',
            )}`.as('participant'),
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
        const pairs = [
          ['list', row.old_list, row.list],
          ['join', row.old_join, row.join],
          ['menu', row.old_menu, row.join],
          ['participant', row.old_participant, row.participant],
        ] as const
        for (const [name, before, after] of pairs) {
          if (Boolean(before) === Boolean(after)) continue
          if (lostToRevocation(actorCase, before, after)) {
            if (actorCase.kind === 'human' && project.audienceRole)
              revokedAudienceRules.add(name)
            continue
          }
          if (lostToBotDefaultRole(actorCase, project, before, after)) {
            botDefaultRoleRules.add(name)
            continue
          }
          mismatches.push(`${label}: ${name} ${before} -> ${after}`)
        }
      }
    }
    expect(mismatches).toEqual([])
    expect([...revokedAudienceRules].sort()).toEqual([
      'join',
      'list',
      'menu',
      'participant',
    ])
    expect([...botDefaultRoleRules].sort()).toEqual([
      'join',
      'list',
      'menu',
      'participant',
    ])
  }, 60_000)
  test("placement matches the old rule from the holder's home workspace, and from the project workspace except for an active member row outside the holder's home, a workspace project whose members only view takes a Can post role, and a bot takes an explicit one", async () => {
    const unexplained: string[] = []
    let outsideMemberRows = 0
    let viewOnlyMemberRows = 0
    let botRows = 0
    for (const actorCase of matrix.actors) {
      const { actor } = actorCase
      for (const workspaceId of [
        homeWorkspace(actorCase),
        `ws-${actorCase.index}`,
      ]) {
        const user = { id: actor.id, workspaceId }
        const rows = await projectRows(actorCase, (query) =>
          query
            .select([
              'c.id',
              ...([false, true] as const).flatMap((restrictedAgent) => [
                sql<number>`${oldProjectPlacementSql(
                  user,
                  sql.ref('c.id'),
                  restrictedAgent,
                )}`.as(`old ${restrictedAgent}`),
                sql<number>`${projectPlacementSql(
                  user,
                  sql.ref('c.id'),
                  restrictedAgent,
                )}`.as(`new ${restrictedAgent}`),
              ]),
            ])
            .execute(),
        )
        for (const project of matrix.projects.get(actorCase.index) ?? []) {
          const label = `${describeCase(actorCase, project)}, placed from ${workspaceId}`
          const row = rows.get(project.id)
          if (!row) {
            unexplained.push(`${label}: project row missing`)
            continue
          }
          for (const restrictedAgent of [false, true] as const) {
            const before = row[`old ${restrictedAgent}`]
            const after = row[`new ${restrictedAgent}`]
            if (before === after) continue
            if (
              workspaceId !== homeWorkspace(actorCase) &&
              actorCase.home === 'other workspace' &&
              actorCase.membership?.status === 'active' &&
              before === 1
            ) {
              outsideMemberRows += 1
              continue
            }
            const posts = Number(
              projectRoleAllows(
                postingRole(actorCase, project, restrictedAgent),
                'project.post',
              ),
            )
            if (actorCase.kind !== 'human' && before === 1 && after === posts) {
              botRows += 1
              continue
            }
            if (
              project.workspaceDefaultRole === 'viewer' &&
              before === 1 &&
              after === posts
            ) {
              viewOnlyMemberRows += 1
              continue
            }
            unexplained.push(
              `${label}${restrictedAgent ? ', restricted agent' : ''}: ${before} -> ${after}`,
            )
          }
        }
      }
    }
    expect(unexplained).toEqual([])
    expect(outsideMemberRows).toBeGreaterThan(0)
    expect(viewOnlyMemberRows).toBeGreaterThan(0)
    expect(botRows).toBeGreaterThan(0)
  }, 120_000)
})

describe('project files open and list as before, except for a revoked viewer', () => {
  async function changedOpenAndList(artifactsInContainerWorkspace: boolean) {
    const { db, sqlite } = createMigratedInMemoryDb()
    const viewers = seedAccessMatrix(sqlite, { artifactsInContainerWorkspace })
    const changed: Array<{
      label: string
      sameWorkspace: boolean
      allowedLoss: 'grant' | 'project audience' | 'bot default role' | null
    }> = []
    for (const { id } of viewers) {
      const input = { viewerUserId: id, now: FILE_NOW }
      const rows = await db
        .selectFrom('shareables')
        .innerJoin(
          'artifact_containers as file_container',
          'file_container.id',
          'shareables.container_id',
        )
        .select([
          'shareables.id',
          sql<number>`shareables.workspace_id = file_container.workspace_id`.as(
            'same_workspace',
          ),
          sql<number>`${workspaceAccessRevokedSql(sql.ref('shareables.workspace_id'), id)}`.as(
            'revoked_in_file_workspace',
          ),
          sql<number>`${workspaceAccessRevokedSql(sql.ref('file_container.workspace_id'), id)}`.as(
            'revoked_in_project_workspace',
          ),
          sql<number>`${anonymousLinkAllowedSql(FILE_NOW)}`.as('anonymous'),
          oldOpenOrListSql(input, false).as('old_open'),
          canOpenSql(input).as('open'),
          oldOpenOrListSql(input, true).as('old_list'),
          canListSql(input).as('list'),
        ])
        .where('shareables.id', '>', `${id}/`)
        .where('shareables.id', '<', `${id}0`)
        .execute()
      for (const row of rows) {
        const [before, after] = [
          [row.old_open, row.old_list],
          [row.open, row.list],
        ].map((pair) => pair.map((value) => Boolean(value)))
        if (before![0] === after![0] && before![1] === after![1]) continue
        const [viewerId, container, visibility, , flags] = row.id.split('/')
        const viewer =
          VIEWERS[Number(viewerId!.slice(1, viewerId!.indexOf('.')))]!
        const lostOnly =
          (before![0] || !after![0]) &&
          (before![1] || !after![1]) &&
          !(row.anonymous && !after![0])
        const revokedGrant =
          flags![1] === '1' && row.revoked_in_file_workspace === 1
        const revokedAudience =
          visibility === 'project' &&
          CONTAINERS[Number(container)]!.audience &&
          viewer.verified &&
          row.revoked_in_project_workspace === 1
        const botDefaultRole =
          viewer.kind === 'bot' &&
          visibility === 'project' &&
          CONTAINERS[Number(container)]!.base === 'workspace'
        changed.push({
          label: `${describeFileCase(row.id)}: open ${String(row.old_open)} -> ${String(row.open)}, list ${String(row.old_list)} -> ${String(row.list)}`,
          sameWorkspace: row.same_workspace === 1,
          allowedLoss: !lostOnly
            ? null
            : revokedGrant
              ? 'grant'
              : revokedAudience
                ? 'project audience'
                : botDefaultRole
                  ? 'bot default role'
                  : null,
        })
      }
    }
    await db.destroy()
    return changed
  }

  test('canOpenSql and canListSql match the old rules for every viewer and every file kept in its project workspace, except that a revoked viewer no longer gets in through a grant or the project audience, and a bot no longer gets in through a workspace project', async () => {
    const changed = await changedOpenAndList(true)
    expect(
      changed.filter((row) => !row.allowedLoss).map((row) => row.label),
    ).toEqual([])
    expect(new Set(changed.map((row) => row.allowedLoss))).toEqual(
      new Set(['grant', 'project audience', 'bot default role']),
    )
  }, 120_000)

  // Placement and moves keep a file in its project's workspace. For a file
  // seeded in another workspace, the project role now reads the project's
  // workspace, as the project page and project list always did.
  test('only a file outside its project workspace decides differently for a viewer whose access is not revoked', async () => {
    const changed = await changedOpenAndList(false)
    const unexplained = changed.filter((row) => !row.allowedLoss)
    expect(unexplained.filter((row) => row.sameWorkspace)).toEqual([])
    expect(unexplained.length).toBeGreaterThan(0)
  }, 120_000)
})

describe("project files are written as before, except that writing to another poster's project file takes what posting there takes", () => {
  async function writeDecisions(artifactsInContainerWorkspace: boolean) {
    const { db, sqlite } = createMigratedInMemoryDb()
    const viewers = seedAccessMatrix(sqlite, { artifactsInContainerWorkspace })
    const mismatches: string[] = []
    let refused = 0
    for (const { id, viewer } of viewers) {
      const user = {
        id,
        workspaceId: `${id}:${viewer.home === 'artifact' ? 'artifact' : 'home'}`,
        email: `Viewer-${id}@Example.com`,
        emailVerified: viewer.verified,
      }
      const rows = await db
        .selectFrom('shareables')
        .select([
          'shareables.id',
          'shareables.visibility',
          'shareables.link_expires_at',
          'shareables.link_suspended_at',
          sql<number>`${oldWritableShareableSql(user)}`.as('old_sql'),
          sql<number>`${writableShareableSql(user, null)}`.as('sql'),
          sql<number>`${oldProjectPlacementSql(
            user,
            sql.ref('shareables.container_id'),
          )}`.as('posts'),
          sql<string | null>`(
            SELECT kind FROM artifact_containers
            WHERE id = shareables.container_id
          )`.as('container_kind'),
        ])
        .where('shareables.id', '>', `${id}/`)
        .where('shareables.id', '<', `${id}0`)
        .execute()
      for (const row of rows) {
        const owner = row.id.split('/')[4]![0] === '1'
        const keeps = (before: boolean) =>
          before &&
          (row.container_kind !== 'project' || owner || row.posts === 1)
        const lookups =
          ['project', 'workspace'].includes(row.visibility) &&
          row.link_expires_at === null &&
          row.link_suspended_at === null
            ? [
                Boolean(await oldLookupWritableShareable(db, user, row.id)),
                Boolean(await findWritableShareable(db, user, row.id, null)),
              ]
            : []
        if (row.old_sql === 1 && row.sql === 0) refused += 1
        if (
          Boolean(row.sql) !== keeps(row.old_sql === 1) ||
          (lookups.length > 0 && lookups[1] !== keeps(lookups[0]!))
        )
          mismatches.push(
            `${describeFileCase(row.id)}, posts ${row.posts}: writableShareableSql ${String(row.old_sql)} -> ${String(row.sql)}, findWritableShareable ${lookups.join(' -> ')}`,
          )
      }
    }
    await db.destroy()
    return { mismatches, refused }
  }

  test.each([true, false])(
    'writableShareableSql and findWritableShareable keep every old decision a poster or owner holds and refuse the rest (file kept in its project workspace: %s)',
    async (artifactsInContainerWorkspace) => {
      const { mismatches, refused } = await writeDecisions(
        artifactsInContainerWorkspace,
      )
      expect(mismatches).toEqual([])
      expect(refused).toBeGreaterThan(0)
    },
    180_000,
  )
})

describe('the search index decides project files as before, except for a revoked searcher', () => {
  test('the index predicate lists the same files as the old one for every visibility input, except the project files a revoked searcher reached through the project', () => {
    const index = new DatabaseSync(':memory:')
    index.exec(
      `${LOCAL_VISIBILITY_SCHEMA} CREATE TABLE documents (shareable TEXT PRIMARY KEY);
       INSERT INTO workspace_policy VALUES (1, 1);`,
    )
    const containers: string[] = []
    for (const kind of ['project', 'inbox'])
      for (const base of ['workspace', 'private'])
        for (const creator of ['actor', 'someone'])
          for (const archived of [null, T]) {
            const id = `c-${containers.length}`
            containers.push(id)
            index
              .prepare('INSERT INTO container_policy VALUES (?, ?, ?, ?, ?)')
              .run(id, kind, base, creator, archived)
          }
    for (const container of [...containers, null, 'c-missing'])
      for (const visibility of ['private', 'workspace', 'project', 'link'])
        for (const owner of ['actor', 'someone']) {
          const id = `${container}/${visibility}/${owner}`
          index.prepare('INSERT INTO documents VALUES (?)').run(id)
          index
            .prepare('INSERT INTO file_policy VALUES (?, ?, ?, ?, NULL, NULL)')
            .run(id, owner, container, visibility)
        }
    const listed = (predicate: { sql: string; bindings: unknown[] }) =>
      (
        index
          .prepare(
            `SELECT d.shareable FROM documents d WHERE (${predicate.sql}) ORDER BY 1`,
          )
          .all(...(predicate.bindings as string[])) as Array<{
          shareable: string
        }>
      ).map((row) => row.shareable)

    const mismatches: string[] = []
    let listedProjectFiles = 0
    let revokedProjectFiles = 0
    for (const identity of [true, false])
      for (const ownWorkspace of [true, false])
        for (const teamAdmin of [true, false])
          for (const defaults of [[], containers.filter((_, i) => i % 3 === 0)])
            for (const includeArchived of [false, true])
              for (const home of [false, true])
                for (const agent of [false, true]) {
                  const input: SearchVisibility = {
                    protocol: 2,
                    actor: 'actor',
                    identity,
                    ownWorkspace,
                    teamAdmin,
                    grants: [],
                    defaults,
                    recency: [],
                    now: T,
                    includeArchived,
                    home,
                    agent,
                  }
                  const before = listed(oldVisibilityPredicate(input))
                  const after = listed(visibilityPredicate(input))
                  listedProjectFiles += after.filter((id) =>
                    id.includes('/project/'),
                  ).length
                  const dropped = before.filter((id) => !after.includes(id))
                  revokedProjectFiles += identity ? 0 : dropped.length
                  if (
                    after.some((id) => !before.includes(id)) ||
                    (dropped.length > 0 &&
                      (identity ||
                        dropped.some((id) => !id.includes('/project/'))))
                  )
                    mismatches.push(JSON.stringify(input))
                }
    expect(mismatches).toEqual([])
    expect(listedProjectFiles).toBeGreaterThan(0)
    expect(revokedProjectFiles).toBeGreaterThan(0)
  })
})
