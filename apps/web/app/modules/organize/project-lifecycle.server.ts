import { type Kysely, sql } from 'kysely'
import type { DB } from '~/types/db'
import type {
  ProjectBaseVisibility,
  ProjectWorkspaceDefaultRole,
} from '~/lib/shareable-types'
import { projectLimitForPlan } from '~/lib/billing-plan.server'
import { nowIso } from '~/lib/datetime'
import { nanoid } from 'nanoid'
import { isSqliteConstraintError } from '~/lib/d1-errors.server'
import { planTier } from '~/lib/plan-tier'
import {
  type ProjectSummary,
  type ShareableViewer,
  findWorkspaceProjectAnyState,
  normalizeProjectName,
  normalizeProjectDescription,
} from './projects.server'
import {
  saveProjectShareDefaults,
  listProjectAudienceEmails,
} from './project-share-defaults.server'
import { scheduleWorkspaceSearch } from '~/services/search-index/schedule.server'
import { projectActionAllowedSql, type ProjectAction } from '~/modules/access'

export type CreateProjectContainerResult =
  | { kind: 'ok'; id: string }
  | { kind: 'project-name-conflict' }
  | {
      kind: 'project-limit-reached'
      limit: number
      billingWorkspaceId: string
      observedPlan: 'free' | 'plus'
    }

export async function createProjectContainer(
  db: Kysely<DB>,
  workspaceId: string,
  createdById: string,
  input: {
    name: string
    description: string | null
    baseVisibility: ProjectBaseVisibility
  },
): Promise<CreateProjectContainerResult> {
  const workspace = await db
    .selectFrom('workspaces')
    .select('plan')
    .where('id', '=', workspaceId)
    .executeTakeFirst()
  const limit = projectLimitForPlan(workspace?.plan)
  const now = nowIso()
  const id = nanoid()

  if (limit !== null) {
    let result
    try {
      result = await sql`
        INSERT INTO artifact_containers (
        id,
        workspace_id,
        kind,
        owner_user_id,
        created_by_id,
        name,
        description,
        base_visibility,
        archived_at,
        created_at,
        updated_at
      )
      SELECT
        ${id},
        ${workspaceId},
        'project',
        NULL,
        ${createdById},
        ${input.name},
        ${input.description},
        ${input.baseVisibility},
        NULL,
        ${now},
        ${now}
      WHERE (
        SELECT COUNT(*)
        FROM artifact_containers
        WHERE workspace_id = ${workspaceId}
          AND kind = 'project'
          AND archived_at IS NULL
      ) < ${limit}
      `.execute(db)
    } catch (error) {
      if (
        isSqliteConstraintError(error) &&
        (await activeProjectNameExists(db, workspaceId, input.name))
      ) {
        return { kind: 'project-name-conflict' }
      }
      throw error
    }
    if (Number(result.numAffectedRows ?? 0n) === 0) {
      return {
        kind: 'project-limit-reached',
        limit,
        billingWorkspaceId: workspaceId,
        observedPlan:
          planTier(workspace?.plan) === 'individual' ? 'plus' : 'free',
      }
    }
    await insertCreatorMembershipOrRollback(db, id, createdById, now)
    return { kind: 'ok', id }
  }

  try {
    await db
      .insertInto('artifact_containers')
      .values({
        id,
        workspace_id: workspaceId,
        kind: 'project',
        owner_user_id: null,
        created_by_id: createdById,
        name: input.name,
        description: input.description,
        base_visibility: input.baseVisibility,
        archived_at: null,
        created_at: now,
        updated_at: now,
      })
      .execute()
  } catch (error) {
    if (
      isSqliteConstraintError(error) &&
      (await activeProjectNameExists(db, workspaceId, input.name))
    ) {
      return { kind: 'project-name-conflict' }
    }
    throw error
  }
  await insertCreatorMembershipOrRollback(db, id, createdById, now)
  return { kind: 'ok', id }
}

// 作成 = 自動参加。D1 は transaction 非対応のため、参加行の INSERT に失敗したら
// 直前に作った container を削除して整合を保つ (補償)。
async function insertCreatorMembershipOrRollback(
  db: Kysely<DB>,
  containerId: string,
  createdById: string,
  now: string,
) {
  try {
    await db
      .insertInto('project_members')
      .values({
        container_id: containerId,
        user_id: createdById,
        joined_at: now,
        last_seen_at: now,
      })
      .execute()
  } catch (error) {
    await db
      .deleteFrom('artifact_containers')
      .where('id', '=', containerId)
      .execute()
      .catch(() => {})
    throw error
  }
}

export async function updateProjectContainer(
  db: Kysely<DB>,
  workspaceId: string,
  projectId: string,
  input: {
    name: string
    description: string | null
    baseVisibility: ProjectBaseVisibility
    workspaceDefaultRole?: ProjectWorkspaceDefaultRole
  },
): Promise<
  | {
      kind: 'ok'
      project: Pick<ProjectSummary, 'id' | 'name' | 'baseVisibility'>
    }
  | { kind: 'not-found' }
  | { kind: 'project-name-conflict' }
> {
  const now = nowIso()
  let result
  try {
    result = await db
      .updateTable('artifact_containers')
      .set({
        name: input.name,
        description: input.description,
        base_visibility: input.baseVisibility,
        workspace_default_role: input.workspaceDefaultRole,
        updated_at: now,
      })
      .where('id', '=', projectId)
      .where('workspace_id', '=', workspaceId)
      .where('kind', '=', 'project')
      .where('archived_at', 'is', null)
      .returning(['id', 'name', 'base_visibility'])
      .executeTakeFirst()
  } catch (error) {
    if (
      isSqliteConstraintError(error) &&
      (await activeProjectNameExists(db, workspaceId, input.name, projectId))
    ) {
      return { kind: 'project-name-conflict' }
    }
    throw error
  }
  if (result?.id !== projectId) return { kind: 'not-found' }
  return {
    kind: 'ok',
    project: {
      id: result.id,
      name: result.name,
      baseVisibility: result.base_visibility,
    },
  }
}

export type ProjectArchiveResult = 'ok' | 'not-found' | 'forbidden'

export type ProjectUnarchiveResult =
  | ProjectArchiveResult
  | { kind: 'project-name-conflict' }
  | {
      kind: 'project-limit-reached'
      limit: number
      billingWorkspaceId: string
      observedPlan: 'free' | 'plus'
    }

export type ProjectDeleteResult =
  | 'ok'
  | 'not-found'
  | 'forbidden'
  | 'not-empty'
  | { kind: 'has-agent-credentials'; holderName: string | null }

export type EditProjectContainerSettingsInput = {
  name?: string | undefined
  description?: string | undefined
  baseVisibility?: ProjectBaseVisibility | undefined
  workspaceDefaultRole?: ProjectWorkspaceDefaultRole | undefined
  addEmails?: string[] | undefined
  removeEmails?: string[] | undefined
  archived?: boolean | undefined
}

export type EditProjectContainerSettingsResult =
  | { kind: 'ok'; project: ProjectSummary; audience: string[] }
  | { kind: 'not-found' }
  | { kind: 'forbidden' }
  | { kind: 'project-archived' }
  | { kind: 'project-name-conflict' }
  | {
      kind: 'project-limit-reached'
      limit: number
      billingWorkspaceId: string
      observedPlan: 'free' | 'plus'
    }
  | { kind: 'too-many-grants' }
  | { kind: 'validation-failed' }
  | {
      kind: 'bot-grant-rejected'
      code:
        | 'bot-stopped-grant-rejected'
        | 'bot-grant-role-invalid'
        | 'bot-grant-workspace-invalid'
        | 'grant-target-invalid'
    }

export async function editProjectContainerSettings(
  db: Kysely<DB>,
  workspaceId: string,
  projectId: string,
  user: { id: string; email: string; emailVerified: boolean },
  input: EditProjectContainerSettingsInput,
): Promise<EditProjectContainerSettingsResult> {
  const current = await findWorkspaceProjectAnyState(
    db,
    workspaceId,
    projectId,
    user,
  )
  if (!current) return { kind: 'not-found' }

  const wantsMetadata =
    input.name !== undefined ||
    input.description !== undefined ||
    input.baseVisibility !== undefined ||
    input.workspaceDefaultRole !== undefined
  const wantsAudience =
    input.addEmails !== undefined || input.removeEmails !== undefined
  const restoreWithMetadata =
    input.archived === false && current.archivedAt !== null && wantsMetadata

  if (input.archived === false && !restoreWithMetadata) {
    const result = await unarchiveProjectContainer(
      db,
      workspaceId,
      projectId,
      user,
    )
    if (result === 'not-found') return { kind: 'not-found' }
    if (result === 'forbidden') return { kind: 'forbidden' }
    if (result !== 'ok') return result
  }

  if (wantsMetadata || wantsAudience) {
    if (current.archivedAt !== null && input.archived !== false) {
      return { kind: 'project-archived' }
    }
    if (!restoreWithMetadata) {
      const project = await loadProjectForManagement(
        db,
        workspaceId,
        projectId,
        user,
        'project.edit',
      )
      if (!project?.allowed) return { kind: 'forbidden' }
    }

    if (wantsMetadata) {
      const name =
        input.name !== undefined
          ? normalizeProjectName(input.name)
          : current.name
      if (!name) return { kind: 'validation-failed' }
      const description =
        input.description !== undefined
          ? normalizeProjectDescription(input.description)
          : current.description
      const baseVisibility =
        input.baseVisibility !== undefined
          ? input.baseVisibility
          : current.baseVisibility
      const workspaceDefaultRole =
        input.workspaceDefaultRole ?? current.workspaceDefaultRole
      if (restoreWithMetadata) {
        const restored = await restoreProjectContainer(
          db,
          workspaceId,
          projectId,
          user,
          { name, description, baseVisibility, workspaceDefaultRole },
        )
        if (restored === 'not-found') return { kind: 'not-found' }
        if (restored === 'forbidden') return { kind: 'forbidden' }
        if (restored !== 'ok') return restored
      } else {
        const updated = await updateProjectContainer(
          db,
          workspaceId,
          projectId,
          { name, description, baseVisibility, workspaceDefaultRole },
        )
        if (updated.kind !== 'ok') return updated
      }
    }

    if (wantsAudience) {
      const result = await saveProjectShareDefaults(
        db,
        workspaceId,
        projectId,
        user,
        { addEmails: input.addEmails, removeEmails: input.removeEmails },
        user.email,
      )
      if (result === 'not-found') return { kind: 'not-found' }
      if (result === 'forbidden') return { kind: 'forbidden' }
      if (result === 'too-many') return { kind: 'too-many-grants' }
      if (result !== 'ok') {
        return { kind: 'bot-grant-rejected', code: result }
      }
    }
  }

  if (input.archived === true) {
    const result = await archiveProjectContainer(
      db,
      workspaceId,
      projectId,
      user,
    )
    if (result === 'not-found') return { kind: 'not-found' }
    if (result === 'forbidden') return { kind: 'forbidden' }
  }

  const [after, audience] = await Promise.all([
    findWorkspaceProjectAnyState(db, workspaceId, projectId, user),
    listProjectAudienceEmails(db, workspaceId, projectId),
  ])
  return { kind: 'ok', project: after ?? current, audience }
}

async function loadProjectForManagement(
  db: Kysely<DB>,
  workspaceId: string,
  projectId: string,
  actor: ShareableViewer,
  action: ProjectAction,
): Promise<{
  allowed: boolean
  archivedAt: string | null
  name: string
  description: string | null
  baseVisibility: ProjectBaseVisibility
} | null> {
  const row = await db
    .selectFrom('artifact_containers as c')
    .select([
      'c.archived_at',
      'c.name',
      'c.description',
      'c.base_visibility',
      sql<number>`${projectActionAllowedSql('c', actor, action)}`.as('allowed'),
    ])
    .where('c.id', '=', projectId)
    .where('c.workspace_id', '=', workspaceId)
    .where('c.kind', '=', 'project')
    .executeTakeFirst()
  if (!row) return null
  return {
    allowed: row.allowed === 1,
    archivedAt: row.archived_at,
    name: row.name,
    description: row.description,
    baseVisibility: row.base_visibility,
  }
}

export async function archiveProjectContainer(
  db: Kysely<DB>,
  workspaceId: string,
  projectId: string,
  actor: ShareableViewer,
): Promise<ProjectArchiveResult> {
  const project = await loadProjectForManagement(
    db,
    workspaceId,
    projectId,
    actor,
    'project.archive',
  )
  if (!project) return 'not-found'
  if (!project.allowed) return 'forbidden'
  if (project.archivedAt !== null) return 'ok'

  const now = nowIso()
  await db
    .updateTable('artifact_containers')
    .set({ archived_at: now, updated_at: now })
    .where('id', '=', projectId)
    .where('workspace_id', '=', workspaceId)
    .where('kind', '=', 'project')
    .where('archived_at', 'is', null)
    .executeTakeFirst()
  scheduleWorkspaceSearch(workspaceId)
  return 'ok'
}

export function unarchiveProjectContainer(
  db: Kysely<DB>,
  workspaceId: string,
  projectId: string,
  actor: ShareableViewer,
): Promise<ProjectUnarchiveResult> {
  return restoreProjectContainer(db, workspaceId, projectId, actor)
}

async function restoreProjectContainer(
  db: Kysely<DB>,
  workspaceId: string,
  projectId: string,
  actor: ShareableViewer,
  settings?: {
    name: string
    description: string | null
    baseVisibility: ProjectBaseVisibility
    workspaceDefaultRole: ProjectWorkspaceDefaultRole
  },
): Promise<ProjectUnarchiveResult> {
  const project = await loadProjectForManagement(
    db,
    workspaceId,
    projectId,
    actor,
    'project.archive',
  )
  if (!project) return 'not-found'
  if (!project.allowed) return 'forbidden'
  if (project.archivedAt === null && !settings) return 'ok'

  const restoredSettings = settings ?? {
    name: project.name,
    description: project.description,
    baseVisibility: project.baseVisibility,
  }

  const workspace = await db
    .selectFrom('workspaces')
    .select('plan')
    .where('id', '=', workspaceId)
    .executeTakeFirst()
  const limit = projectLimitForPlan(workspace?.plan)
  const now = nowIso()

  if (limit !== null) {
    let result
    const metadataAssignments = settings
      ? sql`
          name = ${settings.name},
          description = ${settings.description},
          base_visibility = ${settings.baseVisibility},
          workspace_default_role = ${settings.workspaceDefaultRole},
        `
      : sql``
    try {
      result = await sql`
        UPDATE artifact_containers
      SET ${metadataAssignments}
          archived_at = NULL,
          updated_at = ${now}
      WHERE id = ${projectId}
        AND workspace_id = ${workspaceId}
        AND kind = 'project'
        AND (
          archived_at IS NULL
          OR (
            SELECT COUNT(*)
            FROM artifact_containers
            WHERE workspace_id = ${workspaceId}
              AND kind = 'project'
              AND archived_at IS NULL
          ) < ${limit}
        )
      `.execute(db)
    } catch (error) {
      if (
        isSqliteConstraintError(error) &&
        (await activeProjectNameExists(
          db,
          workspaceId,
          restoredSettings.name,
          projectId,
        ))
      ) {
        return { kind: 'project-name-conflict' }
      }
      throw error
    }
    if (Number(result.numAffectedRows ?? 0n) === 0) {
      return {
        kind: 'project-limit-reached',
        limit,
        billingWorkspaceId: workspaceId,
        observedPlan:
          planTier(workspace?.plan) === 'individual' ? 'plus' : 'free',
      }
    }
    scheduleWorkspaceSearch(workspaceId)
    return 'ok'
  }

  try {
    await db
      .updateTable('artifact_containers')
      .set(
        settings
          ? {
              name: settings.name,
              description: settings.description,
              base_visibility: settings.baseVisibility,
              workspace_default_role: settings.workspaceDefaultRole,
              archived_at: null,
              updated_at: now,
            }
          : {
              archived_at: null,
              updated_at: now,
            },
      )
      .where('id', '=', projectId)
      .where('workspace_id', '=', workspaceId)
      .where('kind', '=', 'project')
      .executeTakeFirst()
  } catch (error) {
    if (
      isSqliteConstraintError(error) &&
      (await activeProjectNameExists(
        db,
        workspaceId,
        restoredSettings.name,
        projectId,
      ))
    ) {
      return { kind: 'project-name-conflict' }
    }
    throw error
  }
  scheduleWorkspaceSearch(workspaceId)
  return 'ok'
}

async function activeProjectNameExists(
  db: Kysely<DB>,
  workspaceId: string,
  name: string,
  excludeProjectId?: string,
): Promise<boolean> {
  let query = db
    .selectFrom('artifact_containers')
    .select('id')
    .where('workspace_id', '=', workspaceId)
    .where('kind', '=', 'project')
    .where('archived_at', 'is', null)
    .where(sql<boolean>`name COLLATE NOCASE = ${name}`)
  if (excludeProjectId) query = query.where('id', '!=', excludeProjectId)
  return Boolean(await query.executeTakeFirst())
}

function isContainerNotEmptyTriggerError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : String(error)
  return message.includes(
    'artifact_containers with shareables cannot be deleted',
  )
}

function isForeignKeyConstraintError(error: unknown): boolean {
  if (!(error instanceof Error)) {
    return String(error).includes('FOREIGN KEY constraint failed')
  }
  // D1 can wrap the SQLite text so it only appears on error.cause.
  return (
    error.message.includes('FOREIGN KEY constraint failed') ||
    (error.cause instanceof Error &&
      error.cause.message.includes('FOREIGN KEY constraint failed'))
  )
}

const liveFamilySql = (now: string) => sql<number>`
  EXISTS (
    SELECT 1 FROM cli_refresh_credentials AS credential
    WHERE credential.family_id = fa.family_id
      AND credential.revoked_at IS NULL
      AND credential.expires_at > ${now}
  )
  OR EXISTS (
    SELECT 1 FROM cli_refresh_sessions AS link
    JOIN sessions ON sessions.id = link.session_id
    WHERE link.family_id = fa.family_id
      AND sessions.expires_at > ${now}
  )
`

async function findLiveAgentCredentialHolder(
  db: Kysely<DB>,
  projectId: string,
  now: string,
): Promise<{ found: boolean; holderName: string | null }> {
  const family = await sql<{ name: string | null }>`
    SELECT users.name AS name
    FROM cli_family_authorities AS fa
    JOIN users ON users.id = fa.user_id
    WHERE (fa.project_id = ${projectId} OR EXISTS (
      SELECT 1 FROM bot_destination_projects d WHERE d.family_id = fa.family_id AND d.project_id = ${projectId}))
      AND (${liveFamilySql(now)})
    LIMIT 1
  `.execute(db)
  if (family.rows.length > 0) {
    return { found: true, holderName: family.rows[0]?.name ?? null }
  }
  const bootstrap = await sql<{ name: string | null }>`
    SELECT users.name AS name
    FROM cli_session_authorities AS sa
    JOIN sessions ON sessions.id = sa.session_id
    JOIN users ON users.id = sessions.user_id
    WHERE sa.project_id = ${projectId}
      AND sa.family_id IS NULL
      AND sa.expires_at > ${now}
      AND sessions.expires_at > ${now}
    LIMIT 1
  `.execute(db)
  if (bootstrap.rows.length > 0) {
    return { found: true, holderName: bootstrap.rows[0]?.name ?? null }
  }
  return { found: false, holderName: null }
}

async function detachNonLiveAgentCredentials(
  db: Kysely<DB>,
  projectId: string,
  now: string,
): Promise<void> {
  await sql`DELETE FROM bot_destination_projects
    WHERE project_id = ${projectId} AND NOT EXISTS (
      SELECT 1 FROM cli_family_authorities fa
      WHERE fa.family_id = bot_destination_projects.family_id AND (${liveFamilySql(now)})
    )`.execute(db)
  await sql`
    UPDATE cli_family_authorities
    SET project_id = NULL
    WHERE project_id = ${projectId}
      AND NOT EXISTS (
        SELECT 1 FROM cli_family_authorities AS fa
        WHERE fa.family_id = cli_family_authorities.family_id
          AND (${liveFamilySql(now)})
      )
  `.execute(db)
  await sql`
    UPDATE cli_session_authorities
    SET project_id = NULL
    WHERE project_id = ${projectId}
      AND NOT (
        family_id IS NULL
        AND expires_at > ${now}
        AND EXISTS (
          SELECT 1 FROM sessions
          WHERE sessions.id = cli_session_authorities.session_id
            AND sessions.expires_at > ${now}
        )
      )
      AND NOT (
        family_id IS NOT NULL
        AND EXISTS (
          SELECT 1 FROM cli_family_authorities AS fa
          WHERE fa.family_id = cli_session_authorities.family_id
            AND (${liveFamilySql(now)})
        )
      )
  `.execute(db)
}

export async function deleteProjectContainer(
  db: Kysely<DB>,
  workspaceId: string,
  projectId: string,
  actor: ShareableViewer,
): Promise<ProjectDeleteResult> {
  const project = await loadProjectForManagement(
    db,
    workspaceId,
    projectId,
    actor,
    'project.delete',
  )
  if (!project) return 'not-found'
  if (!project.allowed) return 'forbidden'

  const occupant = await db
    .selectFrom('shareables')
    .select('id')
    .where('container_id', '=', projectId)
    .where('workspace_id', '=', workspaceId)
    .executeTakeFirst()
  if (occupant) return 'not-empty'

  const now = nowIso()
  const live = await findLiveAgentCredentialHolder(db, projectId, now)
  if (live.found) {
    return { kind: 'has-agent-credentials', holderName: live.holderName }
  }
  await detachNonLiveAgentCredentials(db, projectId, now)

  try {
    const result = await db
      .deleteFrom('artifact_containers')
      .where('id', '=', projectId)
      .where('workspace_id', '=', workspaceId)
      .where('kind', '=', 'project')
      .executeTakeFirst()
    if (Number(result.numDeletedRows ?? 0n) === 0) return 'not-found'
    return 'ok'
  } catch (error) {
    if (isContainerNotEmptyTriggerError(error)) return 'not-empty'
    if (isForeignKeyConstraintError(error)) {
      const raced = await findLiveAgentCredentialHolder(db, projectId, nowIso())
      return { kind: 'has-agent-credentials', holderName: raced.holderName }
    }
    throw error
  }
}
