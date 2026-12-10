import type { Kysely } from 'kysely'
import type { SessionUser } from '~/lib/user'
import { projectActionAllowedSql } from '~/modules/access'
import type { DB } from '~/types/db'
import { canUpdateShareableVersion } from '~/services/owned-shareables.server'
import {
  gitHubCommitUrl,
  gitHubCompareUrl,
  gitHubFolderLabel,
  gitHubTreeUrl,
} from './github-folder.server'
import { isSkillScript } from './skill-run-policy.server'

export type SkillPageSource = {
  label: string
  folderUrl: string
  commit: string
  commitUrl: string
  checkedAt: string
  problem: string | null
  waiting: {
    commit: string
    changesUrl: string
    scripts: string[]
    canBringIn: boolean
  } | null
  rolledBack: { commit: string; commitUrl: string } | null
}

export type SkillPageDetails = {
  name: string
  description: string
  version: number
  files: Array<{ path: string; script: boolean }>
  defaultFor: Array<{ id: string; name: string }>
  myDefault: boolean
  source: SkillPageSource | null
}

export async function skillPageDetails(
  db: Kysely<DB>,
  user: SessionUser,
  skill: { id: string; versionId: string },
): Promise<SkillPageDetails | null> {
  const [files, defaultFor, mine, source] = await Promise.all([
    db
      .selectFrom('versions')
      .innerJoin('skill_versions', 'skill_versions.version_id', 'versions.id')
      .innerJoin('version_files', 'version_files.version_id', 'versions.id')
      .select([
        'versions.number',
        'skill_versions.name',
        'skill_versions.description',
        'version_files.path',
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
    db
      .selectFrom('skill_sources')
      .select([
        'repository',
        'path',
        'ref',
        'commit_sha',
        'checked_at',
        'problem',
        'waiting_commit',
        'waiting_scripts',
        'rolled_back_commit',
      ])
      .where('shareable_id', '=', skill.id)
      .executeTakeFirst(),
  ])
  const canBringIn =
    source?.waiting_commit != null &&
    (await canUpdateShareableVersion(db, user, skill.id))
  const first = files[0]
  if (!first || first.number === null) return null
  return {
    name: first.name,
    description: first.description,
    version: first.number,
    files: files.map((file) => ({
      path: file.path,
      script: isSkillScript(file.path),
    })),
    defaultFor,
    myDefault: mine !== undefined,
    source: source
      ? {
          label: gitHubFolderLabel(source),
          folderUrl: gitHubTreeUrl(source, source.ref ?? 'HEAD'),
          commit: source.commit_sha,
          commitUrl: gitHubTreeUrl(source, source.commit_sha),
          checkedAt: source.checked_at,
          problem: source.rolled_back_commit ? null : source.problem,
          rolledBack: source.rolled_back_commit
            ? {
                commit: source.rolled_back_commit,
                commitUrl: gitHubCommitUrl(source, source.rolled_back_commit),
              }
            : null,
          waiting: source.waiting_commit
            ? {
                commit: source.waiting_commit,
                changesUrl: gitHubCompareUrl(
                  source,
                  source.commit_sha,
                  source.waiting_commit,
                ),
                scripts: JSON.parse(source.waiting_scripts ?? '[]') as string[],
                canBringIn,
              }
            : null,
        }
      : null,
  }
}
