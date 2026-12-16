import type { Kysely } from 'kysely'
import { runD1Batch } from '~/lib/d1-batch.server'
import { nowIso } from '~/lib/datetime'
import { displayTitleSql } from '~/lib/display-title-sql.server'
import {
  officialsFirstInOrder,
  officialStarterOf,
  type SkillStarterId,
} from '~/lib/skill-starters'
import type { SessionUser } from '~/lib/user'
import { isHomeWorkspaceAdmin, visibleShareables } from '~/modules/access'
import type { DB } from '~/types/db'
import { skillDefaultAuditQuery } from './skill-defaults.server'

export type WorkspaceSkillChoice = {
  id: string
  name: string
  title: string
  description: string
  official?: SkillStarterId | null
}

export type WorkspaceSkillSettings = {
  defaultSkill: WorkspaceSkillChoice | null
  followSources: boolean
}

export type UpdateWorkspaceSkillSettingsResult =
  | { kind: 'ok'; settings: WorkspaceSkillSettings }
  | { kind: 'forbidden' }
  | { kind: 'skill-not-found' }
  | { kind: 'skill-not-shared-with-workspace' }

export async function workspaceSkillSettings(
  db: Kysely<DB>,
  user: SessionUser,
): Promise<WorkspaceSkillSettings> {
  const [row, choices] = await Promise.all([
    db
      .selectFrom('workspace_skill_settings')
      .select(['default_skill_shareable_id', 'follow_sources'])
      .where('workspace_id', '=', user.workspaceId)
      .executeTakeFirst(),
    workspaceSkillChoices(db, user),
  ])
  return {
    defaultSkill:
      choices.find((choice) => choice.id === row?.default_skill_shareable_id) ??
      null,
    followSources: (row?.follow_sources ?? 1) === 1,
  }
}

export async function followsSourcesByDefault(
  db: Kysely<DB>,
  workspaceId: string,
): Promise<boolean> {
  const row = await db
    .selectFrom('workspace_skill_settings')
    .select('follow_sources')
    .where('workspace_id', '=', workspaceId)
    .executeTakeFirst()
  return (row?.follow_sources ?? 1) === 1
}

export async function workspaceSkillChoices(
  db: Kysely<DB>,
  user: SessionUser,
): Promise<WorkspaceSkillChoice[]> {
  const rows = await visibleShareables(
    db,
    {
      kind: 'workspace',
      viewerUserId: user.id,
      workspaceId: user.workspaceId,
    },
    nowIso(),
  )
    .innerJoin(
      'skill_versions',
      'skill_versions.version_id',
      'shareables.current_version_id',
    )
    .select([
      'shareables.id',
      'skill_versions.name',
      displayTitleSql('shareables').as('title'),
      'skill_versions.description',
      'skill_versions.source_url',
    ])
    .where('shareables.artifact_kind', '=', 'skill')
    .where('shareables.visibility', '=', 'workspace')
    .orderBy('skill_versions.name')
    .orderBy('shareables.id')
    .execute()
  return rows
    .map(({ source_url, ...row }) => ({
      ...row,
      official: officialStarterOf(source_url)?.id ?? null,
    }))
    .sort(officialsFirstInOrder)
}

export async function updateWorkspaceSkillSettings(
  db: Kysely<DB>,
  user: SessionUser,
  change: { defaultSkillId?: string | null; followSources?: boolean },
): Promise<UpdateWorkspaceSkillSettingsResult> {
  const [admin, current] = await Promise.all([
    isHomeWorkspaceAdmin(db, user, user.workspaceId),
    workspaceSkillSettings(db, user),
  ])
  if (!admin) return { kind: 'forbidden' }
  let defaultSkill = current.defaultSkill
  if (change.defaultSkillId !== undefined) {
    if (change.defaultSkillId === null) defaultSkill = null
    else {
      const chosen = await workspaceSkill(db, user, change.defaultSkillId)
      if (chosen.kind !== 'ok') return chosen
      defaultSkill = chosen.skill
    }
  }
  const followSources = change.followSources ?? current.followSources
  const values = {
    default_skill_shareable_id: defaultSkill?.id ?? null,
    follow_sources: followSources ? 1 : 0,
    updated_by_id: user.id,
    updated_at: nowIso(),
  }
  await runD1Batch(
    db,
    skillDefaultAuditQuery(db, {
      actorId: user.id,
      workspaceId: user.workspaceId,
      at: values.updated_at,
      level: 'workspace',
      projectId: null,
      current: db
        .selectFrom('workspace_skill_settings')
        .select('default_skill_shareable_id')
        .where('workspace_id', '=', user.workspaceId)
        .$asScalar(),
      nextSkillId: values.default_skill_shareable_id,
    }),
    db
      .insertInto('workspace_skill_settings')
      .values({ workspace_id: user.workspaceId, ...values })
      .onConflict((conflict) =>
        conflict.column('workspace_id').doUpdateSet(values),
      ),
  )
  return { kind: 'ok', settings: { defaultSkill, followSources } }
}

async function workspaceSkill(
  db: Kysely<DB>,
  user: SessionUser,
  skillId: string,
): Promise<
  | { kind: 'ok'; skill: WorkspaceSkillChoice }
  | { kind: 'skill-not-found' }
  | { kind: 'skill-not-shared-with-workspace' }
> {
  const row = await visibleShareables(
    db,
    {
      kind: 'workspace',
      viewerUserId: user.id,
      workspaceId: user.workspaceId,
    },
    nowIso(),
  )
    .innerJoin(
      'skill_versions',
      'skill_versions.version_id',
      'shareables.current_version_id',
    )
    .select([
      'shareables.id',
      'shareables.visibility',
      'skill_versions.name',
      displayTitleSql('shareables').as('title'),
      'skill_versions.description',
    ])
    .where('shareables.artifact_kind', '=', 'skill')
    .where('shareables.id', '=', skillId)
    .executeTakeFirst()
  if (!row) return { kind: 'skill-not-found' }
  if (row.visibility !== 'workspace')
    return { kind: 'skill-not-shared-with-workspace' }
  return {
    kind: 'ok',
    skill: {
      id: row.id,
      name: row.name,
      title: row.title,
      description: row.description,
    },
  }
}

export async function membersWithoutOwnDefault(
  db: Kysely<DB>,
  workspaceId: string,
): Promise<number> {
  const row = await db
    .selectFrom('workspace_members')
    .innerJoin('users', 'users.id', 'workspace_members.user_id')
    .select((eb) => eb.fn.countAll<number>().as('count'))
    .where('workspace_members.workspace_id', '=', workspaceId)
    .where('workspace_members.status', '=', 'active')
    .where('users.kind', '=', 'human')
    .where(({ not, exists, selectFrom }) =>
      not(
        exists(
          selectFrom('user_default_skills')
            .select('user_default_skills.user_id')
            .whereRef('user_default_skills.user_id', '=', 'users.id')
            .where('user_default_skills.workspace_id', '=', workspaceId),
        ),
      ),
    )
    .executeTakeFirst()
  return Number(row?.count ?? 0)
}
