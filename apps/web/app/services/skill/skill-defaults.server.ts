import { sql, type Expression, type Kysely } from 'kysely'
import { nanoid } from 'nanoid'
import { runD1Batch } from '~/lib/d1-batch.server'
import { nowIso } from '~/lib/datetime'
import { displayTitleSql } from '~/lib/display-title-sql.server'
import {
  officialsFirstInOrder,
  officialStarterOf,
  SKILL_STARTERS,
} from '~/lib/skill-starters'
import type { Visibility } from '~/lib/shareable-types'
import { isOrgWorkspace, type SessionUser } from '~/lib/user'
import {
  openShareable,
  projectActionAllowedSql,
  visibleShareables,
  type ShareableScope,
} from '~/modules/access'
import type { DB } from '~/types/db'
import type { SkillRef } from './skill-default-chain.server'

type DefaultSkill = { id: string; name: string }

export type SetDefaultSkillResult =
  | { kind: 'ok'; skill: DefaultSkill | null }
  | { kind: 'project-not-found' }
  | { kind: 'project-archived' }
  | { kind: 'forbidden' }
  | { kind: 'skill-not-found' }
  | { kind: 'skill-not-in-workspace' }
  | { kind: 'skill-not-shared-with-project' }

export async function setDefaultSkill(
  db: Kysely<DB>,
  user: SessionUser,
  target: { projectId: string | null; skillId: string | null },
): Promise<SetDefaultSkillResult> {
  const [project, skill] = await Promise.all([
    target.projectId === null
      ? null
      : projectEditAccess(db, user, target.projectId),
    target.skillId === null
      ? null
      : openWorkspaceSkill(db, user, target.skillId),
  ])
  if (project && project.kind !== 'ok') return project
  if (skill && skill.kind !== 'ok') return skill
  if (
    skill &&
    target.projectId !== null &&
    !membersCanOpen(user, skill.placement, target.projectId)
  )
    return { kind: 'skill-not-shared-with-project' }
  const chosen = skill?.skill ?? null
  const at = nowIso()
  const { projectId } = target
  const slot =
    projectId === null
      ? {
          current: db
            .selectFrom('user_default_skills')
            .select('skill_shareable_id')
            .where('user_id', '=', user.id)
            .where('workspace_id', '=', user.workspaceId),
          change:
            chosen === null
              ? db
                  .deleteFrom('user_default_skills')
                  .where('user_id', '=', user.id)
                  .where('workspace_id', '=', user.workspaceId)
              : db
                  .insertInto('user_default_skills')
                  .values({
                    user_id: user.id,
                    workspace_id: user.workspaceId,
                    skill_shareable_id: chosen.id,
                    set_at: at,
                  })
                  .onConflict((conflict) =>
                    conflict.columns(['user_id', 'workspace_id']).doUpdateSet({
                      skill_shareable_id: chosen.id,
                      set_at: at,
                    }),
                  ),
        }
      : {
          current: db
            .selectFrom('project_default_skills')
            .select('skill_shareable_id')
            .where('project_container_id', '=', projectId),
          change:
            chosen === null
              ? db
                  .deleteFrom('project_default_skills')
                  .where('project_container_id', '=', projectId)
              : db
                  .insertInto('project_default_skills')
                  .values({
                    project_container_id: projectId,
                    skill_shareable_id: chosen.id,
                    set_by_id: user.id,
                    set_at: at,
                  })
                  .onConflict((conflict) =>
                    conflict.column('project_container_id').doUpdateSet({
                      skill_shareable_id: chosen.id,
                      set_by_id: user.id,
                      set_at: at,
                    }),
                  ),
        }
  await runD1Batch(
    db,
    skillDefaultAuditQuery(db, {
      actorId: user.id,
      workspaceId: user.workspaceId,
      at,
      level: projectId === null ? 'user' : 'project',
      projectId,
      current: slot.current.$asScalar(),
      nextSkillId: chosen?.id ?? null,
    }),
    slot.change,
  )
  return { kind: 'ok', skill: chosen }
}

export function skillDefaultAuditQuery(
  db: Kysely<DB>,
  input: {
    actorId: string
    workspaceId: string
    at: string
    level: 'project' | 'user' | 'workspace'
    projectId: string | null
    current: Expression<string | null>
    nextSkillId: string | null
  },
) {
  return db
    .insertInto('activities')
    .columns([
      'id',
      'workspace_id',
      'actor_user_id',
      'type',
      'subject_type',
      'subject_id',
      'payload',
      'created_at',
    ])
    .expression((eb) =>
      eb
        .selectFrom('versions')
        .innerJoin('skill_versions', 'skill_versions.version_id', 'versions.id')
        .select([
          eb.val(nanoid()).as('id'),
          eb.val(input.workspaceId).as('workspace_id'),
          eb.val(input.actorId).as('actor_user_id'),
          eb
            .val(
              input.nextSkillId === null
                ? 'skill.default.clear'
                : 'skill.default.set',
            )
            .as('type'),
          eb.val('shareable').as('subject_type'),
          'versions.shareable_id as subject_id',
          sql<string>`json_object('name', skill_versions.name, 'level', ${input.level}, 'project_id', ${input.projectId}, 'project_name', (SELECT name FROM artifact_containers WHERE id = ${input.projectId}))`.as(
            'payload',
          ),
          eb.val(input.at).as('created_at'),
        ])
        .where('versions.shareable_id', '=', input.nextSkillId ?? input.current)
        .where(sql<boolean>`${input.current} IS NOT ${input.nextSkillId}`)
        .orderBy('versions.number', 'desc')
        .limit(1),
    )
}

export async function projectDefaultSkills(
  db: Kysely<DB>,
  scope: ShareableScope,
  projectId?: string,
): Promise<Map<string, DefaultSkill>> {
  const rows = await visibleShareables(db, scope, nowIso())
    .innerJoin(
      'project_default_skills',
      'project_default_skills.skill_shareable_id',
      'shareables.id',
    )
    .innerJoin(
      'skill_versions',
      'skill_versions.version_id',
      'shareables.current_version_id',
    )
    .select([
      'project_default_skills.project_container_id',
      'shareables.id',
      'skill_versions.name',
    ])
    .where('shareables.artifact_kind', '=', 'skill')
    .$if(projectId !== undefined, (query) =>
      query.where(
        'project_default_skills.project_container_id',
        '=',
        projectId!,
      ),
    )
    .execute()
  return new Map(
    rows.map((row) => [
      row.project_container_id,
      { id: row.id, name: row.name },
    ]),
  )
}

export type ProjectSkillChoice = SkillRef & {
  description: string
  membersCanOpen: boolean
}

export async function projectSkillChoices(
  db: Kysely<DB>,
  user: SessionUser,
  projectId: string,
): Promise<ProjectSkillChoice[]> {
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
      'shareables.visibility',
      'shareables.container_id',
      'skill_versions.name',
      displayTitleSql('shareables').as('title'),
      'skill_versions.description',
      'skill_versions.source_url',
    ])
    .where('shareables.artifact_kind', '=', 'skill')
    .orderBy('skill_versions.name')
    .orderBy('shareables.id')
    .execute()
  const added: ProjectSkillChoice[] = rows.map((row) => ({
    id: row.id,
    name: row.name,
    title: row.title,
    official: officialStarterOf(row.source_url)?.id ?? null,
    description: row.description,
    membersCanOpen: membersCanOpen(
      user,
      {
        visibility: row.visibility,
        containerId: row.container_id,
        official: officialStarterOf(row.source_url) !== undefined,
      },
      projectId,
    ),
  }))
  const notYetAdded: ProjectSkillChoice[] =
    user.selfUploadEnabled === true
      ? SKILL_STARTERS.filter(
          (starter) => !added.some((choice) => choice.official === starter.id),
        ).map((starter) => ({
          id: starter.id,
          name: starter.id,
          title: starter.id,
          official: starter.id,
          description: '',
          membersCanOpen: true,
        }))
      : []
  return [...added, ...notYetAdded].sort(
    (a, b) =>
      Number(b.membersCanOpen) - Number(a.membersCanOpen) ||
      officialsFirstInOrder(a, b),
  )
}

async function projectEditAccess(
  db: Kysely<DB>,
  user: SessionUser,
  projectId: string,
): Promise<Exclude<SetDefaultSkillResult, { kind: 'ok' }> | { kind: 'ok' }> {
  const project = await db
    .selectFrom('artifact_containers as project')
    .innerJoin('users as setter', (join) => join.on('setter.id', '=', user.id))
    .select([
      'project.archived_at',
      sql<number>`${projectActionAllowedSql('project', { row: 'setter' }, 'project.view')}`.as(
        'can_view',
      ),
      sql<number>`${projectActionAllowedSql('project', { row: 'setter' }, 'project.edit')}`.as(
        'can_edit',
      ),
    ])
    .where('project.id', '=', projectId)
    .where('project.kind', '=', 'project')
    .executeTakeFirst()
  if (!project || project.can_view !== 1) return { kind: 'project-not-found' }
  if (project.can_edit !== 1) return { kind: 'forbidden' }
  if (project.archived_at !== null) return { kind: 'project-archived' }
  return { kind: 'ok' }
}

type SkillPlacement = {
  visibility: Visibility
  containerId: string | null
  official: boolean
}

function membersCanOpen(
  user: SessionUser,
  placement: SkillPlacement,
  projectId: string,
): boolean {
  return (
    (placement.official && !isOrgWorkspace(user)) ||
    placement.visibility === 'workspace' ||
    (placement.visibility === 'project' && placement.containerId === projectId)
  )
}

async function openWorkspaceSkill(
  db: Kysely<DB>,
  user: SessionUser,
  skillId: string,
): Promise<
  | Extract<
      SetDefaultSkillResult,
      { kind: 'skill-not-found' } | { kind: 'skill-not-in-workspace' }
    >
  | { kind: 'ok'; skill: DefaultSkill; placement: SkillPlacement }
> {
  const opened = await openShareable(
    db,
    { shareableId: skillId, viewerUserId: user.id, now: nowIso() },
    (shareable) =>
      shareable
        .innerJoin(
          'skill_versions',
          'skill_versions.version_id',
          'shareables.current_version_id',
        )
        .select([
          'shareables.workspace_id',
          'shareables.artifact_kind',
          'shareables.visibility',
          'shareables.container_id',
          'skill_versions.name',
          'skill_versions.source_url',
        ]),
  )
  if (opened.kind !== 'open' || opened.shareable.artifact_kind !== 'skill')
    return { kind: 'skill-not-found' }
  if (opened.shareable.workspace_id !== user.workspaceId)
    return { kind: 'skill-not-in-workspace' }
  return {
    kind: 'ok',
    skill: { id: skillId, name: opened.shareable.name },
    placement: {
      visibility: opened.shareable.visibility,
      containerId: opened.shareable.container_id,
      official: officialStarterOf(opened.shareable.source_url) !== undefined,
    },
  }
}
