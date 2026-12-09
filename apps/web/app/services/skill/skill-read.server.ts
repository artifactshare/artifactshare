import type { SkillScriptKind, SkillScriptSize } from '@artifactshare/contract'
import { env } from 'cloudflare:workers'
import type { Kysely } from 'kysely'
import { nanoid } from 'nanoid'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { nowIso } from '~/lib/datetime'
import { computeFileSha256 } from '~/lib/sha256'
import type { Visibility } from '~/lib/shareable-types'
import { normalizeBundlePath } from '~/lib/static-site-bundle-paths'
import type { SessionUser } from '~/lib/user'
import {
  authorizeAgentArtifactRead,
  openShareable,
  projectActionAllowedSql,
} from '~/modules/access'
import { getArtifact } from '~/services/storage.server'
import type { DB } from '~/types/db'
import { SKILL_ENTRYPOINT } from './skill-manifest.server'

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
  script: { kind: SkillScriptKind; size: SkillScriptSize } | null
}

export type SkillRead = {
  id: string
  scriptsApproved: boolean
  visibility: Visibility
  name: string
  description: string
  version: { id: string; number: number; folderSha256: string }
  files: SkillFile[]
  skillMd: string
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
  | { kind: 'ok'; source: 'project' | 'user'; skill: SkillRead }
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
      source: 'project' | 'user'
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
  | { kind: 'ok'; source: 'project' | 'user'; skill: LoadedSkill }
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

export async function withheldSkillScripts(
  db: Kysely<DB>,
  user: SessionUser,
  shareable: { kind: string; workspaceId: string; versionId: string },
): Promise<ReadonlySet<string>> {
  if (
    shareable.kind !== 'skill' ||
    scriptsApproved(shareable.workspaceId, user)
  )
    return new Set()
  const scripts = await db
    .selectFrom('skill_scripts')
    .select('path')
    .where('version_id', '=', shareable.versionId)
    .execute()
  return new Set(scripts.map((script) => script.path))
}

export type OpenSkillScriptResult =
  | {
      kind: 'ok'
      skill: Omit<SkillRead, 'skillMd'>
      file: SkillFile & { script: NonNullable<SkillFile['script']> }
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
  const { script } = file
  if (!script) return { kind: 'not-a-script' }
  return { kind: 'ok', skill, file: { ...file, script } }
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
    .leftJoin('skill_scripts', (join) =>
      join
        .onRef('skill_scripts.version_id', '=', 'version_files.version_id')
        .onRef('skill_scripts.path', '=', 'version_files.path'),
    )
    .select([
      'versions.id as version_id',
      'versions.number',
      'skill_versions.name',
      'skill_versions.description',
      'skill_versions.folder_sha256',
      'version_files.path',
      'version_files.sha256',
      'version_files.size_bytes',
      'version_files.mime_type',
      'version_files.r2_key',
      'skill_scripts.kind as script_kind',
      'skill_scripts.size as script_size',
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
  return {
    id: skillId,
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
    },
    files: rows.map((row) => ({
      path: row.path,
      sha256: row.sha256,
      size: row.size_bytes,
      mimeType: row.mime_type,
      r2Key: row.r2_key,
      script:
        row.script_kind && row.script_size
          ? { kind: row.script_kind, size: row.script_size }
          : null,
    })),
  }
}

async function defaultSkillCandidates(
  db: Kysely<DB>,
  user: SessionUser,
  projectId: string | null,
): Promise<Array<{ source: 'project' | 'user'; skillId: string }> | null> {
  const [project, mine] = await Promise.all([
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
  ])
  if (project === undefined) return null
  return [
    ...(project?.skill_shareable_id
      ? [{ source: 'project' as const, skillId: project.skill_shareable_id }]
      : []),
    ...(mine
      ? [{ source: 'user' as const, skillId: mine.skill_shareable_id }]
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
