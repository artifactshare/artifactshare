import type { Kysely } from 'kysely'
import type { SkillSourceName } from '~/lib/skill-source-form'
import type { SessionUser } from '~/lib/user'
import { nowIso } from '~/lib/datetime'
import {
  findWritableShareable,
  isHomeWorkspaceAdmin,
  openShareable,
  projectActionAllowedSql,
} from '~/modules/access'
import type { DB } from '~/types/db'
import {
  gitHubCommitUrl,
  gitHubCompareUrl,
  gitHubFolderLabel,
  gitHubTreeUrl,
  skillSourceName,
} from './github-folder.server'
import {
  selectSkillGovernance,
  skillMaintainerRows,
  skillMaintainersOf,
  type SkillMaintainers,
} from './skill-maintainers.server'
import { isSkillScript } from './skill-run-policy.server'

export type SkillPageSource = {
  label: string
  name: SkillSourceName
  folderUrl: string
  commit: string
  commitUrl: string
  checkedAt: string
  problem: string | null
  rolledBack: { commit: string; commitUrl: string } | null
  follows: boolean
  newer: { commit: string; compareUrl: string } | null
}

export type SkillPageDetails = {
  name: string
  description: string
  version: number
  files: Array<{ path: string; script: boolean }>
  defaultFor: Array<{ id: string; name: string }>
  myDefault: boolean
  workspaceDefault: { canChange: boolean; isDefault: boolean } | null
  canChangeSource: boolean
  source: SkillPageSource | null
  maintainers: SkillMaintainers | null
}

export async function skillPageDetails(
  db: Kysely<DB>,
  user: SessionUser,
  skill: { id: string; versionId: string },
): Promise<SkillPageDetails | null> {
  const [
    files,
    defaultFor,
    mine,
    source,
    shared,
    admin,
    writable,
    maintainers,
  ] = await Promise.all([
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
        'rolled_back_commit',
        'follows',
        'newer_commit',
      ])
      .where('shareable_id', '=', skill.id)
      .executeTakeFirst(),
    openShareable(
      db,
      { shareableId: skill.id, viewerUserId: user.id, now: nowIso() },
      (shareable) =>
        selectSkillGovernance(shareable, user)
          .leftJoin(
            'workspace_skill_settings',
            'workspace_skill_settings.workspace_id',
            'shareables.workspace_id',
          )
          .select([
            'shareables.visibility',
            'workspace_skill_settings.default_skill_shareable_id',
          ]),
    ).then((opened) => (opened.kind === 'open' ? opened.shareable : null)),
    isHomeWorkspaceAdmin(db, user, user.workspaceId),
    findWritableShareable(db, user, skill.id, null, 'version'),
    skillMaintainerRows(db, skill.id).execute(),
  ])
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
    workspaceDefault:
      shared?.workspace_id === user.workspaceId &&
      shared.visibility === 'workspace'
        ? {
            canChange: admin,
            isDefault: shared.default_skill_shareable_id === skill.id,
          }
        : null,
    canChangeSource: writable !== null,
    maintainers: shared ? skillMaintainersOf(shared, maintainers) : null,
    source: source
      ? {
          label: gitHubFolderLabel(source),
          name: skillSourceName(source),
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
          follows: source.follows === 1,
          newer: source.newer_commit
            ? {
                commit: source.newer_commit,
                compareUrl: gitHubCompareUrl(
                  source,
                  source.commit_sha,
                  source.newer_commit,
                ),
              }
            : null,
        }
      : null,
  }
}
