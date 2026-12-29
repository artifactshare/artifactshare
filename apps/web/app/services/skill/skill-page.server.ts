import { sql, type Kysely } from 'kysely'
import { displayTitleSql } from '~/lib/display-title-sql.server'
import {
  parseFollowProblem,
  type FollowProblem,
  type SkillSourceName,
} from '~/lib/skill-source-form'
import {
  availableVisibilitiesFor,
  allowsVisibility,
  type EditableVisibility,
  type ProjectBaseVisibility,
} from '~/lib/shareable-types'
import { officialStarterOf, type SkillStarterId } from '~/lib/skill-starters'
import { displayName } from '~/lib/team-management'
import type { StoredTitle } from '~/lib/title-override'
import { getOwnerInitial, isOrgWorkspace, type SessionUser } from '~/lib/user'
import { nowIso } from '~/lib/datetime'
import {
  visibleVersionSql,
  findWritableShareable,
  isHomeWorkspaceAdmin,
  openShareable,
  projectActionAllowedSql,
  userCanOpenShareableSql,
} from '~/modules/access'
import { listGrants, type GrantEntry } from '~/modules/sharing'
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
import { visibleSkills } from './skill-default-chain.server'
import { readSkillFile } from './skill-read.server'
import { isSkillScript } from './skill-run-policy.server'
import { commitInUrl } from './skill-source.server'

export type SkillPageSource = {
  label: string
  name: SkillSourceName
  folderUrl: string
  commit: string
  commitUrl: string
  checkedAt: string
  problem: FollowProblem | null
  rolledBack: { commit: string; commitUrl: string } | null
  follows: boolean
  newer: { commit: string; compareUrl: string } | null
}

export type SkillPageVersion = {
  id: string
  number: number
  current: boolean
  publishedAt: string
  publishedBy: string | null
  commit: string | null
  sameAs: number | null
  sameAsCurrent: boolean
}

const VERSIONS_SHOWN = 10

export type SkillPageOrigin = {
  id: string | null
  name: string
  number: number
}

export type SkillPageOwnerSettings = {
  stored: StoredTitle
  availableVisibilities: EditableVisibility[]
  projectBaseVisibility: ProjectBaseVisibility | null
  workspaceHd: string | null
  grants: GrantEntry[]
  owner: {
    id: string
    email: string | null
    name: string | null
    image: string | null
    initial: string
  }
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
  versions: { shown: SkillPageVersion[]; total: number }
  copiedFrom: SkillPageOrigin | null
  canCopy: boolean
  canDelete: boolean
  ownerSettings: SkillPageOwnerSettings | null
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
    versions,
  ] = await Promise.all([
    db
      .selectFrom('versions')
      .innerJoin('skill_versions', 'skill_versions.version_id', 'versions.id')
      .innerJoin('version_files', 'version_files.version_id', 'versions.id')
      .select([
        'versions.number',
        'skill_versions.name',
        'skill_versions.description',
        'skill_versions.folder_sha256',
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
          .leftJoin(
            'artifact_containers as place',
            'place.id',
            'shareables.container_id',
          )
          .leftJoin(
            'skill_copies',
            'skill_copies.shareable_id',
            'shareables.id',
          )
          .select([
            'shareables.visibility',
            'shareables.title_override',
            'shareables.derived_title',
            'skill_owner.image as owner_image',
            'workspace_skill_settings.default_skill_shareable_id',
            'place.kind as place_kind',
            'place.base_visibility as place_base_visibility',
            'skill_copies.source_shareable_id',
            'skill_copies.source_name',
            'skill_copies.source_number',
            sql<number>`${userCanOpenShareableSql({
              shareableId: sql.ref('skill_copies.source_shareable_id'),
              userId: user.id,
              now: nowIso(),
            })}`.as('source_open'),
          ]),
    ).then((opened) => (opened.kind === 'open' ? opened.shareable : null)),
    isHomeWorkspaceAdmin(db, user, user.workspaceId),
    findWritableShareable(db, user, skill.id, null, 'version'),
    skillMaintainerRows(db, skill.id).execute(),
    db
      .selectFrom('versions')
      .innerJoin('skill_versions', 'skill_versions.version_id', 'versions.id')
      .leftJoin('users as publisher', 'publisher.id', 'versions.created_by_id')
      .select((eb) => [
        'versions.id',
        'versions.number',
        'versions.created_at',
        'versions.published_at',
        'skill_versions.folder_sha256',
        'skill_versions.source_url',
        'publisher.name as publisher_name',
        'publisher.email as publisher_email',
        eb
          .selectFrom('versions as earlier')
          .innerJoin(
            'skill_versions as earlier_skill',
            'earlier_skill.version_id',
            'earlier.id',
          )
          .select((inner) => inner.fn.min('earlier.number').as('number'))
          .whereRef('earlier.shareable_id', '=', 'versions.shareable_id')
          .where('earlier.status', '=', 'published')
          .whereRef('earlier.number', '<', 'versions.number')
          .whereRef(
            'earlier_skill.folder_sha256',
            '=',
            'skill_versions.folder_sha256',
          )
          .as('same_as'),
        sql<number>`count(*) over ()`.as('total'),
      ])
      .where('versions.shareable_id', '=', skill.id)
      .where('versions.status', '=', 'published')
      .where('versions.number', 'is not', null)
      .where(visibleVersionSql(user.id))
      .orderBy('versions.number', 'desc')
      .limit(VERSIONS_SHOWN)
      .execute(),
  ])
  const first = files[0]
  if (!first || first.number === null) return null
  const ownerSettings =
    shared?.owner_id === user.id
      ? await skillOwnerSettings(db, user, skill.id, shared)
      : null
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
    copiedFrom:
      shared?.source_name == null || shared.source_number == null
        ? null
        : {
            id: shared.source_open ? shared.source_shareable_id : null,
            name: shared.source_name,
            number: shared.source_number,
          },
    canCopy:
      shared !== null &&
      !(shared.owner_id === user.id && shared.place_kind === 'inbox'),
    canDelete: writable !== null,
    ownerSettings,
    versions: {
      shown: versions.flatMap((version) =>
        version.number === null
          ? []
          : [
              {
                id: version.id,
                number: version.number,
                current: version.id === skill.versionId,
                publishedAt: version.published_at ?? version.created_at,
                publishedBy:
                  version.publisher_email === null
                    ? null
                    : displayName({
                        name: version.publisher_name,
                        email: version.publisher_email,
                      }),
                commit: commitInUrl(version.source_url),
                sameAs: version.same_as,
                sameAsCurrent: version.folder_sha256 === first.folder_sha256,
              },
            ],
      ),
      total: Number(versions[0]?.total ?? 0),
    },
    source: source
      ? {
          label: gitHubFolderLabel(source),
          name: skillSourceName(source),
          folderUrl: gitHubTreeUrl(source, source.ref ?? 'HEAD'),
          commit: source.commit_sha,
          commitUrl: gitHubTreeUrl(source, source.commit_sha),
          checkedAt: source.checked_at,
          problem: source.rolled_back_commit
            ? null
            : parseFollowProblem(source.problem),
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

async function skillOwnerSettings(
  db: Kysely<DB>,
  user: SessionUser,
  skillId: string,
  shared: {
    title_override: string | null
    derived_title: string | null
    place_kind: 'project' | 'inbox' | null
    place_base_visibility: ProjectBaseVisibility | null
    owner_id: string
    owner_name: string | null
    owner_email: string
    owner_image: string | null
  },
): Promise<SkillPageOwnerSettings | null> {
  const grants = await listGrants(db, user, skillId)
  if (grants.kind !== 'ok') return null
  const inProject = shared.place_kind === 'project'
  return {
    stored: {
      titleOverride: shared.title_override,
      derivedTitle: shared.derived_title,
    },
    availableVisibilities: availableVisibilitiesFor(
      isOrgWorkspace(user),
      inProject ? 'project' : 'inbox',
    ).filter((visibility) => allowsVisibility('skill', visibility)),
    projectBaseVisibility: inProject ? shared.place_base_visibility : null,
    workspaceHd: user.hd,
    grants: grants.grants,
    owner: {
      id: shared.owner_id,
      email: shared.owner_email,
      name: shared.owner_name,
      image: shared.owner_image,
      initial: getOwnerInitial(shared.owner_name, shared.owner_email),
    },
  }
}

const SKILL_FILE_SHOWN_BYTES = 1024 * 1024

export type SkillFileView = {
  skill: { id: string; title: string; official: SkillStarterId | null }
  version: { number: number; current: boolean }
  files: SkillPageDetails['files']
  path: string
  size: number
  content:
    | { kind: 'text'; text: string }
    | { kind: 'binary' }
    | { kind: 'too-large' }
}

export async function skillFileView(
  db: Kysely<DB>,
  user: SessionUser,
  skillId: string,
  path: string,
  versionNumber: number | null,
): Promise<SkillFileView | null> {
  const reader = { user, agent: null }
  const [skill, read] = await Promise.all([
    visibleSkills(db, reader, nowIso())
      .select([
        'shareables.id',
        'shareables.current_version_id',
        displayTitleSql('shareables').as('title'),
        'skill_versions.source_url',
      ])
      .where('shareables.id', '=', skillId)
      .executeTakeFirst(),
    readSkillFile(db, reader, skillId, path, versionNumber),
  ])
  if (!skill || read.kind !== 'ok') return null
  return {
    skill: {
      id: skill.id,
      title: skill.title,
      official: officialStarterOf(skill.source_url)?.id ?? null,
    },
    version: {
      number: read.skill.version.number,
      current: read.skill.version.id === skill.current_version_id,
    },
    files: read.skill.files.map((file) => ({
      path: file.path,
      script: file.script,
    })),
    path: read.file.path,
    size: read.file.size,
    content: fileContent(read.bytes),
  }
}

function fileContent(bytes: ArrayBuffer): SkillFileView['content'] {
  if (bytes.byteLength > SKILL_FILE_SHOWN_BYTES) return { kind: 'too-large' }
  try {
    return {
      kind: 'text',
      text: new TextDecoder('utf-8', { fatal: true }).decode(bytes),
    }
  } catch {
    return { kind: 'binary' }
  }
}
