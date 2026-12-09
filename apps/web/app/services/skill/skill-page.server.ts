import type { SkillScriptKind } from '@artifactshare/contract'
import type { Kysely } from 'kysely'
import type { SessionUser } from '~/lib/user'
import { projectActionAllowedSql } from '~/modules/access'
import type { DB } from '~/types/db'

export type SkillPageDetails = {
  name: string
  description: string
  version: number
  files: Array<{ path: string; script: SkillScriptKind | null }>
  defaultFor: Array<{ id: string; name: string }>
  myDefault: boolean
}

export async function skillPageDetails(
  db: Kysely<DB>,
  user: SessionUser,
  skill: { id: string; versionId: string },
): Promise<SkillPageDetails | null> {
  const [files, defaultFor, mine] = await Promise.all([
    db
      .selectFrom('versions')
      .innerJoin('skill_versions', 'skill_versions.version_id', 'versions.id')
      .innerJoin('version_files', 'version_files.version_id', 'versions.id')
      .leftJoin('skill_scripts', (join) =>
        join
          .onRef('skill_scripts.version_id', '=', 'version_files.version_id')
          .onRef('skill_scripts.path', '=', 'version_files.path'),
      )
      .select([
        'versions.number',
        'skill_versions.name',
        'skill_versions.description',
        'version_files.path',
        'skill_scripts.kind as script',
      ])
      .where('versions.id', '=', skill.versionId)
      .where('versions.shareable_id', '=', skill.id)
      .orderBy('version_files.path')
      .execute(),
    db
      .selectFrom('project_default_skills')
      .innerJoin(
        'artifact_containers as project',
        'project.id',
        'project_default_skills.project_container_id',
      )
      .innerJoin('users as viewer', (join) =>
        join.on('viewer.id', '=', user.id),
      )
      .select(['project.id', 'project.name'])
      .where('project_default_skills.skill_shareable_id', '=', skill.id)
      .where('project.kind', '=', 'project')
      .where('project.archived_at', 'is', null)
      .where(
        projectActionAllowedSql('project', { row: 'viewer' }, 'project.view'),
      )
      .orderBy('project.name')
      .execute(),
    db
      .selectFrom('user_default_skills')
      .select('skill_shareable_id')
      .where('user_id', '=', user.id)
      .where('workspace_id', '=', user.workspaceId)
      .where('skill_shareable_id', '=', skill.id)
      .executeTakeFirst(),
  ])
  const first = files[0]
  if (!first || first.number === null) return null
  return {
    name: first.name,
    description: first.description,
    version: first.number,
    files: files.map((file) => ({ path: file.path, script: file.script })),
    defaultFor,
    myDefault: mine !== undefined,
  }
}
