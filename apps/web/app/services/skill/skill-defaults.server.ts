import { sql, type Kysely } from 'kysely'
import { nowIso } from '~/lib/datetime'
import type { SessionUser } from '~/lib/user'
import {
  openShareable,
  projectActionAllowedSql,
  visibleShareables,
  type ShareableScope,
} from '~/modules/access'
import type { DB } from '~/types/db'

type DefaultSkill = { id: string; name: string }

export type SetDefaultSkillResult =
  | { kind: 'ok'; skill: DefaultSkill | null }
  | { kind: 'project-not-found' }
  | { kind: 'project-archived' }
  | { kind: 'forbidden' }
  | { kind: 'skill-not-found' }
  | { kind: 'skill-not-in-workspace' }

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
  const chosen = skill?.skill ?? null
  const at = nowIso()

  if (target.projectId !== null) {
    await (chosen === null
      ? db
          .deleteFrom('project_default_skills')
          .where('project_container_id', '=', target.projectId)
          .execute()
      : db
          .insertInto('project_default_skills')
          .values({
            project_container_id: target.projectId,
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
          )
          .execute())
  } else {
    await (chosen === null
      ? db
          .deleteFrom('user_default_skills')
          .where('user_id', '=', user.id)
          .where('workspace_id', '=', user.workspaceId)
          .execute()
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
          )
          .execute())
  }
  return { kind: 'ok', skill: chosen }
}

export async function projectDefaultSkills(
  db: Kysely<DB>,
  scope: ShareableScope,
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
    .execute()
  return new Map(
    rows.map((row) => [
      row.project_container_id,
      { id: row.id, name: row.name },
    ]),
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

async function openWorkspaceSkill(
  db: Kysely<DB>,
  user: SessionUser,
  skillId: string,
): Promise<
  | Extract<
      SetDefaultSkillResult,
      { kind: 'skill-not-found' } | { kind: 'skill-not-in-workspace' }
    >
  | { kind: 'ok'; skill: DefaultSkill }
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
          'skill_versions.name',
        ]),
  )
  if (opened.kind !== 'open' || opened.shareable.artifact_kind !== 'skill')
    return { kind: 'skill-not-found' }
  if (opened.shareable.workspace_id !== user.workspaceId)
    return { kind: 'skill-not-in-workspace' }
  return { kind: 'ok', skill: { id: skillId, name: opened.shareable.name } }
}
