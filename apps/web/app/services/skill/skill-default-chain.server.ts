import type { Kysely } from 'kysely'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { nowIso } from '~/lib/datetime'
import { displayTitleSql } from '~/lib/display-title-sql.server'
import type { SessionUser } from '~/lib/user'
import {
  projectActionAllowedSql,
  visibleShareableSql,
  visibleShareables,
  type ShareableScope,
} from '~/modules/access'
import type { DB } from '~/types/db'

export type SkillRef = { id: string; name: string; title: string }

export type SkillDefaultLevel = 'project' | 'user' | 'workspace'

export const SKILL_DEFAULT_LEVELS: readonly SkillDefaultLevel[] = [
  'project',
  'user',
  'workspace',
]

export type SkillDefaultChain = Record<SkillDefaultLevel, SkillRef | null> & {
  effective: SkillDefaultLevel | null
}

export type SkillCatalogViewer = {
  user: SessionUser
  agent: Extract<CliAuthority, { kind: 'agent' }> | null
}

type BaseDefaults = Pick<SkillDefaultChain, 'user' | 'workspace'>

export function visibleTo(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
  scope: ShareableScope,
  now: string,
) {
  const query = visibleShareables(db, scope, now)
  return viewer.agent
    ? query.where(
        visibleShareableSql(
          {
            kind: 'agent',
            viewerUserId: viewer.user.id,
            authority: viewer.agent,
          },
          now,
        ),
      )
    : query
}

export function visibleSkills(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
  now: string,
) {
  return visibleTo(
    db,
    viewer,
    {
      kind: 'workspace',
      viewerUserId: viewer.user.id,
      workspaceId: viewer.user.workspaceId,
    },
    now,
  )
    .innerJoin(
      'skill_versions',
      'skill_versions.version_id',
      'shareables.current_version_id',
    )
    .where('shareables.artifact_kind', '=', 'skill')
}

export function chainOf(
  project: SkillRef | null,
  base: BaseDefaults,
): SkillDefaultChain {
  const levels = { project, ...base }
  return {
    ...levels,
    effective:
      SKILL_DEFAULT_LEVELS.find((level) => levels[level] !== null) ?? null,
  }
}

export async function skillDefaultChain(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
  projectId: string | null,
): Promise<SkillDefaultChain | null> {
  const now = nowIso()
  const [project, base] = await Promise.all([
    projectId === null ? null : projectDefault(db, viewer, now, projectId),
    baseDefaults(db, viewer, now),
  ])
  if (project === undefined) return null
  return chainOf(project, base)
}

export async function skillDefaultsByProject(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
): Promise<{
  base: BaseDefaults
  projects: Map<string, { project: { id: string; name: string } } & SkillRef>
}> {
  const now = nowIso()
  const [rows, base] = await Promise.all([
    visibleSkills(db, viewer, now)
      .innerJoin(
        'project_default_skills',
        'project_default_skills.skill_shareable_id',
        'shareables.id',
      )
      .innerJoin(
        'artifact_containers as project',
        'project.id',
        'project_default_skills.project_container_id',
      )
      .innerJoin('users as viewer', (join) =>
        join.on('viewer.id', '=', viewer.user.id),
      )
      .select([
        'shareables.id',
        'skill_versions.name',
        displayTitleSql('shareables').as('title'),
        'project.id as project_id',
        'project.name as project_name',
      ])
      .where('project.kind', '=', 'project')
      .where('project.archived_at', 'is', null)
      .where(
        projectActionAllowedSql('project', { row: 'viewer' }, 'project.view'),
      )
      .orderBy('project.name')
      .orderBy('project.id')
      .execute(),
    baseDefaults(db, viewer, now),
  ])
  return {
    base,
    projects: new Map(
      rows.map((row) => [
        row.project_id,
        {
          id: row.id,
          name: row.name,
          title: row.title,
          project: { id: row.project_id, name: row.project_name },
        },
      ]),
    ),
  }
}

async function baseDefaults(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
  now: string,
): Promise<BaseDefaults> {
  const [user, workspace] = await Promise.all([
    db
      .selectFrom('user_default_skills')
      .select('skill_shareable_id')
      .where('user_id', '=', viewer.user.id)
      .where('workspace_id', '=', viewer.user.workspaceId)
      .executeTakeFirst()
      .then((row) => skillRef(db, viewer, now, row?.skill_shareable_id)),
    db
      .selectFrom('workspace_skill_settings')
      .select('default_skill_shareable_id')
      .where('workspace_id', '=', viewer.user.workspaceId)
      .executeTakeFirst()
      .then((row) =>
        skillRef(db, viewer, now, row?.default_skill_shareable_id),
      ),
  ])
  return { user, workspace }
}

async function projectDefault(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
  now: string,
  projectId: string,
): Promise<SkillRef | null | undefined> {
  const project = await db
    .selectFrom('artifact_containers as project')
    .innerJoin('users as viewer', (join) =>
      join.on('viewer.id', '=', viewer.user.id),
    )
    .leftJoin(
      'project_default_skills',
      'project_default_skills.project_container_id',
      'project.id',
    )
    .select('project_default_skills.skill_shareable_id')
    .where('project.id', '=', projectId)
    .where('project.kind', '=', 'project')
    .where(
      projectActionAllowedSql('project', { row: 'viewer' }, 'project.view'),
    )
    .executeTakeFirst()
  if (!project) return undefined
  return await skillRef(db, viewer, now, project.skill_shareable_id)
}

async function skillRef(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
  now: string,
  skillId: string | null | undefined,
): Promise<SkillRef | null> {
  if (!skillId) return null
  const row = await visibleSkills(db, viewer, now)
    .select([
      'shareables.id',
      'skill_versions.name',
      displayTitleSql('shareables').as('title'),
    ])
    .where('shareables.id', '=', skillId)
    .executeTakeFirst()
  return row ?? null
}

export type OpenableSkill = SkillRef & {
  sourceRepository: string | null
  sourcePath: string | null
}

export async function openableSkills(
  db: Kysely<DB>,
  viewer: SkillCatalogViewer,
): Promise<OpenableSkill[]> {
  return await visibleSkills(db, viewer, nowIso())
    .leftJoin('skill_sources', 'skill_sources.shareable_id', 'shareables.id')
    .select([
      'shareables.id',
      'skill_versions.name',
      displayTitleSql('shareables').as('title'),
      'skill_sources.repository as sourceRepository',
      'skill_sources.path as sourcePath',
    ])
    .orderBy('skill_versions.name')
    .orderBy('shareables.id')
    .execute()
}
