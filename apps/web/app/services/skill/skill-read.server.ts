import { env } from 'cloudflare:workers'
import { sql, type Kysely } from 'kysely'
import { nanoid } from 'nanoid'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { nowIso } from '~/lib/datetime'
import { displayTitleSql } from '~/lib/display-title-sql.server'
import { computeFileSha256 } from '~/lib/sha256'
import type { Visibility } from '~/lib/shareable-types'
import { normalizeBundlePath } from '~/lib/static-site-bundle-paths'
import type { SessionUser } from '~/lib/user'
import {
  authorizeAgentArtifactRead,
  openShareable,
  projectActionAllowedSql,
  visibleShareables,
} from '~/modules/access'
import { getArtifact } from '~/services/storage.server'
import type { DB } from '~/types/db'
import { SKILL_ENTRYPOINT } from './skill-manifest.server'
import { isSkillScript } from './skill-run-policy.server'

export type DefaultSkillSource = 'project' | 'user' | 'workspace'

export type SkillReader = {
  user: SessionUser
  surface: 'cli' | 'mcp'
  agent: Extract<CliAuthority, { kind: 'agent' }> | null
}

type SkillFile = {
  path: string
  sha256: string
  size: number
  mimeType: string
  r2Key: string
  script: boolean
}

export type SkillRead = {
  id: string
  scriptsApproved: boolean
  visibility: Visibility
  name: string
  description: string
  version: {
    id: string
    number: number
    folderSha256: string
    sourceUrl: string | null
  }
  files: SkillFile[]
  skillMd: string
  following: {
    rolledBackCommit: string | null
    follows: boolean
    newerCommit: string | null
  } | null
}

type LoadedSkill = Omit<SkillRead, 'skillMd'>

type FileBytesResult =
  | { kind: 'ok'; bytes: ArrayBuffer }
  | { kind: 'source-unavailable' }
  | { kind: 'hash-mismatch' }

export type GetSkillResult =
  | { kind: 'ok'; skill: SkillRead }
  | { kind: 'not-found' }
  | Exclude<FileBytesResult, { kind: 'ok' }>

export type GetDefaultSkillResult =
  | { kind: 'ok'; source: DefaultSkillSource; skill: SkillRead }
  | { kind: 'none' }
  | { kind: 'project-not-found' }
  | Exclude<GetSkillResult, { kind: 'ok' }>

export type ReadSkillFileResult =
  | { kind: 'ok'; file: SkillFile; bytes: ArrayBuffer }
  | { kind: 'not-found' }
  | { kind: 'file-not-found' }
  | { kind: 'not-approved' }
  | Exclude<FileBytesResult, { kind: 'ok' }>

export async function getSkill(
  db: Kysely<DB>,
  reader: SkillReader,
  skillId: string,
  versionNumber: number | null,
): Promise<GetSkillResult> {
  const skill = await loadSkill(db, reader, skillId, versionNumber)
  if (!skill) return { kind: 'not-found' }
  return await recordSkillRead(db, reader, skill)
}

export type SkillCandidate = { id: string; name: string; description: string }

const SKILL_CANDIDATE_LIMIT = 20

export type GetSkillByNameResult =
  | GetSkillResult
  | { kind: 'ambiguous'; matches: SkillCandidate[] }

export async function getSkillByName(
  db: Kysely<DB>,
  reader: SkillReader,
  name: string,
): Promise<GetSkillByNameResult> {
  const matches = await visibleSkills(db, reader)
    .where(sql<string>`lower(skill_versions.name)`, '=', name.toLowerCase())
    .limit(SKILL_CANDIDATE_LIMIT)
    .execute()
  const [only, ...others] = matches
  if (!only) return { kind: 'not-found' }
  if (others.length > 0) return { kind: 'ambiguous', matches }
  return await getSkill(db, reader, only.id, null)
}

export async function skillCandidates(
  db: Kysely<DB>,
  reader: SkillReader,
): Promise<{ skills: SkillCandidate[]; more: boolean }> {
  if (reader.agent) return { skills: [], more: false }
  const rows = await visibleSkills(db, reader)
    .orderBy(
      sql`case when shareables.visibility = 'workspace' then 0 else 1 end`,
    )
    .orderBy('skill_versions.name')
    .orderBy('shareables.id')
    .limit(SKILL_CANDIDATE_LIMIT + 1)
    .execute()
  return {
    skills: rows.slice(0, SKILL_CANDIDATE_LIMIT),
    more: rows.length > SKILL_CANDIDATE_LIMIT,
  }
}

function visibleSkills(db: Kysely<DB>, reader: SkillReader) {
  return visibleShareables(
    db,
    {
      kind: 'workspace',
      viewerUserId: reader.user.id,
      workspaceId: reader.user.workspaceId,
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
      'skill_versions.description',
    ])
    .where('shareables.artifact_kind', '=', 'skill')
}

export async function getDefaultSkill(
  db: Kysely<DB>,
  reader: SkillReader,
  projectId: string | null,
): Promise<GetDefaultSkillResult> {
  const found = await openDefaultSkill(db, reader, projectId)
  if (found.kind !== 'ok') return found
  const read = await recordSkillRead(db, reader, found.skill)
  return read.kind === 'ok' ? { ...read, source: found.source } : read
}

export async function resolveDefaultSkill(
  db: Kysely<DB>,
  reader: SkillReader,
  projectId: string | null,
): Promise<
  | {
      kind: 'ok'
      source: DefaultSkillSource
      skill: { id: string; name: string; version: SkillRead['version'] }
    }
  | { kind: 'none' }
  | { kind: 'project-not-found' }
> {
  const found = await openDefaultSkill(db, reader, projectId)
  if (found.kind !== 'ok') return found
  const { id, name, version } = found.skill
  return { kind: 'ok', source: found.source, skill: { id, name, version } }
}

async function openDefaultSkill(
  db: Kysely<DB>,
  reader: SkillReader,
  projectId: string | null,
): Promise<
  | { kind: 'ok'; source: DefaultSkillSource; skill: LoadedSkill }
  | { kind: 'none' }
  | { kind: 'project-not-found' }
> {
  const candidates = await defaultSkillCandidates(db, reader.user, projectId)
  if (candidates === null) return { kind: 'project-not-found' }
  for (const candidate of candidates) {
    const skill = await loadSkill(db, reader, candidate.skillId, null)
    if (skill) return { kind: 'ok', source: candidate.source, skill }
  }
  return { kind: 'none' }
}

export async function readSkillFile(
  db: Kysely<DB>,
  reader: SkillReader,
  skillId: string,
  path: string,
  versionNumber: number | null,
): Promise<ReadSkillFileResult> {
  const skill = await loadSkill(db, reader, skillId, versionNumber)
  if (!skill) return { kind: 'not-found' }
  const wanted = normalizeBundlePath(path)
  const file = skill.files.find((candidate) => candidate.path === wanted)
  if (!file) return { kind: 'file-not-found' }
  if (file.script && !skill.scriptsApproved) return { kind: 'not-approved' }
  const read = await readFileBytes(file)
  return read.kind === 'ok' ? { kind: 'ok', file, bytes: read.bytes } : read
}

function scriptsApproved(skillWorkspaceId: string, user: SessionUser): boolean {
  return skillWorkspaceId === user.workspaceId
}

export function skillScriptWithheld(
  user: SessionUser,
  shareable: { kind: string; workspaceId: string },
): (path: string) => boolean {
  if (
    shareable.kind !== 'skill' ||
    scriptsApproved(shareable.workspaceId, user)
  )
    return () => false
  return isSkillScript
}

export type OpenSkillScriptResult =
  | {
      kind: 'ok'
      skill: Omit<SkillRead, 'skillMd'>
      file: SkillFile
    }
  | { kind: 'not-found' }
  | { kind: 'file-not-found' }
  | { kind: 'not-a-script' }

export async function openSkillScript(
  db: Kysely<DB>,
  reader: SkillReader,
  skillId: string,
  path: string,
  versionNumber: number | null,
): Promise<OpenSkillScriptResult> {
  const skill = await loadSkill(db, reader, skillId, versionNumber)
  if (!skill) return { kind: 'not-found' }
  const wanted = normalizeBundlePath(path)
  const file = skill.files.find((candidate) => candidate.path === wanted)
  if (!file) return { kind: 'file-not-found' }
  if (!file.script) return { kind: 'not-a-script' }
  return { kind: 'ok', skill, file }
}

async function loadSkill(
  db: Kysely<DB>,
  reader: SkillReader,
  skillId: string,
  versionNumber: number | null,
): Promise<LoadedSkill | null> {
  if (reader.agent) {
    const agentRead = await authorizeAgentArtifactRead(
      db,
      reader.user,
      reader.agent,
      skillId,
    )
    if (agentRead.kind !== 'authorized') return null
  }
  const opened = await openShareable(
    db,
    { shareableId: skillId, viewerUserId: reader.user.id, now: nowIso() },
    (shareable) =>
      shareable.select([
        'shareables.workspace_id',
        'shareables.visibility',
        'shareables.artifact_kind',
        'shareables.current_version_id',
      ]),
  )
  if (opened.kind !== 'open' || opened.shareable.artifact_kind !== 'skill')
    return null
  const { current_version_id: currentVersionId } = opened.shareable
  if (versionNumber === null && currentVersionId === null) return null

  const rows = await db
    .selectFrom('versions')
    .innerJoin('skill_versions', 'skill_versions.version_id', 'versions.id')
    .innerJoin('version_files', 'version_files.version_id', 'versions.id')
    .select([
      'versions.id as version_id',
      'versions.number',
      'skill_versions.name',
      'skill_versions.description',
      'skill_versions.folder_sha256',
      'skill_versions.source_url',
      'version_files.path',
      'version_files.sha256',
      'version_files.size_bytes',
      'version_files.mime_type',
      'version_files.r2_key',
    ])
    .where('versions.shareable_id', '=', skillId)
    .where('versions.status', '=', 'published')
    .where((eb) =>
      versionNumber === null
        ? eb('versions.id', '=', currentVersionId!)
        : eb('versions.number', '=', versionNumber),
    )
    .orderBy('version_files.path')
    .execute()
  const first = rows[0]
  if (!first || first.number === null) return null
  const following = await db
    .selectFrom('skill_sources')
    .select(['rolled_back_commit', 'follows', 'newer_commit'])
    .where('shareable_id', '=', skillId)
    .executeTakeFirst()
  return {
    id: skillId,
    following: following
      ? {
          rolledBackCommit: following.rolled_back_commit,
          follows: following.follows === 1,
          newerCommit: following.newer_commit,
        }
      : null,
    scriptsApproved: scriptsApproved(
      opened.shareable.workspace_id,
      reader.user,
    ),
    visibility: opened.shareable.visibility,
    name: first.name,
    description: first.description,
    version: {
      id: first.version_id,
      number: first.number,
      folderSha256: first.folder_sha256,
      sourceUrl: first.source_url,
    },
    files: rows.map((row) => ({
      path: row.path,
      sha256: row.sha256,
      size: row.size_bytes,
      mimeType: row.mime_type,
      r2Key: row.r2_key,
      script: isSkillScript(row.path),
    })),
  }
}

async function defaultSkillCandidates(
  db: Kysely<DB>,
  user: SessionUser,
  projectId: string | null,
): Promise<Array<{ source: DefaultSkillSource; skillId: string }> | null> {
  const [project, mine, workspace] = await Promise.all([
    projectId === null
      ? null
      : db
          .selectFrom('artifact_containers as project')
          .innerJoin('users as viewer', (join) =>
            join.on('viewer.id', '=', user.id),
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
            projectActionAllowedSql(
              'project',
              { row: 'viewer' },
              'project.view',
            ),
          )
          .executeTakeFirst(),
    db
      .selectFrom('user_default_skills')
      .select('skill_shareable_id')
      .where('user_id', '=', user.id)
      .where('workspace_id', '=', user.workspaceId)
      .executeTakeFirst(),
    db
      .selectFrom('workspace_skill_settings')
      .select('default_skill_shareable_id')
      .where('workspace_id', '=', user.workspaceId)
      .executeTakeFirst(),
  ])
  if (project === undefined) return null
  return [
    ...(project?.skill_shareable_id
      ? [{ source: 'project' as const, skillId: project.skill_shareable_id }]
      : []),
    ...(mine
      ? [{ source: 'user' as const, skillId: mine.skill_shareable_id }]
      : []),
    ...(workspace?.default_skill_shareable_id
      ? [
          {
            source: 'workspace' as const,
            skillId: workspace.default_skill_shareable_id,
          },
        ]
      : []),
  ]
}

async function recordSkillRead(
  db: Kysely<DB>,
  reader: SkillReader,
  skill: LoadedSkill,
): Promise<GetSkillResult> {
  const entrypoint = skill.files.find((file) => file.path === SKILL_ENTRYPOINT)
  if (!entrypoint) return { kind: 'source-unavailable' }
  const read = await readFileBytes(entrypoint)
  if (read.kind !== 'ok') return read
  await db
    .insertInto('skill_reads')
    .values({
      id: nanoid(),
      user_id: reader.user.id,
      skill_shareable_id: skill.id,
      version_id: skill.version.id,
      surface: reader.surface,
      agent_profile_id: reader.agent?.agentProfileId ?? null,
      read_at: nowIso(),
    })
    .execute()
  return {
    kind: 'ok',
    skill: { ...skill, skillMd: new TextDecoder().decode(read.bytes) },
  }
}

async function readFileBytes(file: SkillFile): Promise<FileBytesResult> {
  const object = await getArtifact(env.BUCKET, file.r2Key)
  if (!object?.body) return { kind: 'source-unavailable' }
  const bytes = await new Response(object.body).arrayBuffer()
  if ((await computeFileSha256(bytes)) !== file.sha256)
    return { kind: 'hash-mismatch' }
  return { kind: 'ok', bytes }
}

export async function versionSkillLabels(
  db: Kysely<DB>,
  viewerUserId: string,
  versionIds: ReadonlyArray<string>,
): Promise<
  Map<string, { id: string; name: string; title: string; version: number }>
> {
  if (versionIds.length === 0) return new Map()
  const rows = await db
    .selectFrom('version_skills')
    .innerJoin(
      'skill_versions',
      'skill_versions.version_id',
      'version_skills.skill_version_id',
    )
    .innerJoin('versions', 'versions.id', 'version_skills.skill_version_id')
    .select([
      'version_skills.version_id',
      'version_skills.skill_shareable_id',
      'skill_versions.name',
      'versions.number',
    ])
    .where('version_skills.version_id', 'in', [...versionIds])
    .execute()
  const skillIds = [...new Set(rows.map((row) => row.skill_shareable_id))]
  const now = nowIso()
  const titles = new Map(
    (
      await Promise.all(
        skillIds.map(async (skillId) => {
          const opened = await openShareable(
            db,
            { shareableId: skillId, viewerUserId, now },
            (shareable) =>
              shareable.select(displayTitleSql('shareables').as('title')),
          )
          return opened.kind === 'open'
            ? [[skillId, opened.shareable.title] as const]
            : []
        }),
      )
    ).flat(),
  )
  return new Map(
    rows.flatMap((row) =>
      row.number !== null && titles.has(row.skill_shareable_id)
        ? [
            [
              row.version_id,
              {
                id: row.skill_shareable_id,
                name: row.name,
                title: titles.get(row.skill_shareable_id)!,
                version: row.number,
              },
            ] as const,
          ]
        : [],
    ),
  )
}
