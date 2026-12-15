import type { SkillChoiceSource } from '@artifactshare/contract'
import { env } from 'cloudflare:workers'
import { sql, type Kysely } from 'kysely'
import { nanoid } from 'nanoid'
import { assertNever } from '~/lib/assert-never'
import { isFlagOn } from '~/lib/feature-flags.server'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { nowIso } from '~/lib/datetime'
import { displayTitleSql } from '~/lib/display-title-sql.server'
import { computeFileSha256 } from '~/lib/sha256'
import type { Visibility } from '~/lib/shareable-types'
import { normalizeBundlePath } from '~/lib/static-site-bundle-paths'
import {
  officialStarterOf,
  starterOfId,
  type SkillStarterId,
} from '~/lib/skill-starters'
import type { SessionUser } from '~/lib/user'
import {
  authorizeAgentArtifactRead,
  openShareable,
  visibleShareables,
} from '~/modules/access'
import { getArtifact } from '~/services/storage.server'
import type { DB } from '~/types/db'
import type { SkillChoice } from './skill-check'
import {
  SKILL_DEFAULT_LEVELS,
  skillDefaultChain,
  visibleSkills as catalogSkills,
  type SkillDefaultChain,
} from './skill-default-chain.server'
import { SKILL_ENTRYPOINT, parseFrontmatter } from './skill-manifest.server'
import { isSkillScript } from './skill-run-policy.server'
import {
  ensureOfficialSkill,
  officialStarterNamed,
} from './skill-official.server'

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

export type ReadSkillFileResult =
  | { kind: 'ok'; skill: LoadedSkill; file: SkillFile; bytes: ArrayBuffer }
  | { kind: 'not-found' }
  | { kind: 'file-not-found' }
  | { kind: 'not-approved' }
  | Exclude<FileBytesResult, { kind: 'ok' }>

export async function getSkill(
  db: Kysely<DB>,
  reader: SkillReader,
  skillId: string,
  versionNumber: number | null,
  choice: SkillChoice,
): Promise<GetSkillResult> {
  const id = await officialOrSkillId(db, reader, skillId)
  const skill = id ? await loadSkill(db, reader, id, versionNumber) : null
  if (!skill) return { kind: 'not-found' }
  return await recordSkillRead(db, reader, skill, choice)
}

async function officialOrSkillId(
  db: Kysely<DB>,
  reader: SkillReader,
  skillId: string,
): Promise<string | null> {
  const starter = starterOfId(skillId)
  if (!starter) return skillId
  if (reader.agent) return null
  const ensured = await ensureOfficialSkill(db, reader.user, starter)
  return ensured.kind === 'ok' ? ensured.id : null
}

export type SkillCandidate = {
  id: string
  name: string
  title: string
  description: string
}

const SKILL_CANDIDATE_LIMIT = 20
const SKILL_NAME_SCAN_LIMIT = 500

export type SkillRequest =
  | { kind: 'default'; projectId: string | null }
  | { kind: 'artifact'; artifactId: string }
  | { kind: 'name'; name: string }
  | { kind: 'none' }

export type ChooseSkillResult =
  | {
      kind: 'ok'
      source: SkillChoiceSource
      skill: LoadedSkill
      chain: SkillDefaultChain | null
    }
  | { kind: 'declined' }
  | {
      kind: 'no-skill'
      nameMatch: 'none' | 'many' | null
      candidates: SkillCandidate[]
      more: boolean
      chain: SkillDefaultChain | null
    }
  | { kind: 'project-not-found' }
  | { kind: 'artifact-not-found' }

function choiceOf(source: SkillChoiceSource): SkillChoice {
  return source === 'requested' ? 'chosen' : 'default'
}

export async function chooseSkill(
  db: Kysely<DB>,
  reader: SkillReader,
  request: SkillRequest,
): Promise<ChooseSkillResult> {
  switch (request.kind) {
    case 'none':
      await recordSkillDecline(db, reader)
      return { kind: 'declined' }
    case 'name':
      return await skillByName(db, reader, request.name)
    case 'default':
    case 'artifact': {
      const found = await skillToFollow(
        db,
        reader,
        request.kind === 'artifact'
          ? { artifactId: request.artifactId, beforeVersionId: null }
          : { projectId: request.projectId },
      )
      if (found.kind !== 'none') return found
      return {
        kind: 'no-skill',
        nameMatch: null,
        chain: found.chain,
        ...(await skillCandidates(db, reader)),
      }
    }
    default:
      return assertNever(request)
  }
}

export async function readChosenSkill(
  db: Kysely<DB>,
  reader: SkillReader,
  chosen: Extract<ChooseSkillResult, { kind: 'ok' }>,
): Promise<GetSkillResult> {
  return await recordSkillRead(
    db,
    reader,
    chosen.skill,
    choiceOf(chosen.source),
  )
}

function normalizeSkillName(name: string): string {
  return name.normalize('NFKC').trim().toLowerCase()
}

async function skillByName(
  db: Kysely<DB>,
  reader: SkillReader,
  name: string,
): Promise<ChooseSkillResult> {
  const wanted = normalizeSkillName(name)
  const visible = await visibleSkills(db, reader)
    .orderBy('skill_versions.name')
    .orderBy('shareables.id')
    .limit(SKILL_NAME_SCAN_LIMIT)
    .execute()
  const matches = visible.filter(
    (skill) =>
      normalizeSkillName(skill.name) === wanted ||
      normalizeSkillName(skill.title) === wanted,
  )
  const official =
    matches.length === 0 && reader.agent === null
      ? officialStarterNamed(name)
      : undefined
  if (official) {
    const ensured = await ensureOfficialSkill(db, reader.user, official)
    const skill =
      ensured.kind === 'ok'
        ? await loadSkill(db, reader, ensured.id, null)
        : null
    if (skill) return { kind: 'ok', source: 'requested', skill, chain: null }
  }
  const [only, ...others] = matches
  if (only && others.length === 0) {
    const skill = await loadSkill(db, reader, only.id, null)
    if (skill) return { kind: 'ok', source: 'requested', skill, chain: null }
  }
  if (others.length > 0)
    return {
      kind: 'no-skill',
      nameMatch: 'many',
      chain: null,
      candidates: matches.slice(0, SKILL_CANDIDATE_LIMIT),
      more: matches.length > SKILL_CANDIDATE_LIMIT,
    }
  return {
    kind: 'no-skill',
    nameMatch: 'none',
    chain: null,
    ...(await skillCandidates(db, reader)),
  }
}

export async function skillCandidates(
  db: Kysely<DB>,
  reader: SkillReader,
): Promise<{ candidates: SkillCandidate[]; more: boolean }> {
  if (reader.agent) return { candidates: [], more: false }
  const rows = await visibleSkills(db, reader)
    .orderBy(
      sql`case when shareables.visibility = 'workspace' then 0 else 1 end`,
    )
    .orderBy('skill_versions.name')
    .orderBy('shareables.id')
    .limit(SKILL_CANDIDATE_LIMIT + 1)
    .execute()
  return {
    candidates: rows.slice(0, SKILL_CANDIDATE_LIMIT),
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
      displayTitleSql('shareables').as('title'),
      'skill_versions.description',
    ])
    .where('shareables.artifact_kind', '=', 'skill')
}

type FollowTarget =
  | { projectId: string | null }
  | { artifactId: string; beforeVersionId: string | null }

export type SkillToFollow =
  | {
      kind: 'ok'
      source: Exclude<SkillChoiceSource, 'requested'>
      skill: LoadedSkill
      chain: SkillDefaultChain
    }
  | { kind: 'none'; chain: SkillDefaultChain }
  | { kind: 'project-not-found' }
  | { kind: 'artifact-not-found' }

export async function skillToFollow(
  db: Kysely<DB>,
  reader: SkillReader,
  target: FollowTarget,
): Promise<SkillToFollow> {
  let projectId: string | null
  let previous: string | null = null
  if ('artifactId' in target) {
    const file = await artifactSkillContext(
      db,
      reader,
      target.artifactId,
      target.beforeVersionId,
    )
    if (file === null) return { kind: 'artifact-not-found' }
    projectId = file.projectId
    previous = file.previousSkillId
  } else projectId = target.projectId
  const chain = await skillDefaultChain(db, reader, projectId)
  if (chain === null) return { kind: 'project-not-found' }
  for (const candidate of [
    ...(previous ? [{ source: 'artifact' as const, skillId: previous }] : []),
    ...SKILL_DEFAULT_LEVELS.flatMap((level) => {
      const skill = chain[level]
      return skill ? [{ source: level, skillId: skill.id }] : []
    }),
  ]) {
    const skill = await loadSkill(db, reader, candidate.skillId, null)
    if (skill) return { kind: 'ok', source: candidate.source, skill, chain }
  }
  return { kind: 'none', chain }
}

async function artifactSkillContext(
  db: Kysely<DB>,
  reader: SkillReader,
  artifactId: string,
  beforeVersionId: string | null,
): Promise<{
  projectId: string | null
  previousSkillId: string | null
} | null> {
  if (
    reader.agent &&
    (
      await authorizeAgentArtifactRead(
        db,
        reader.user,
        reader.agent,
        artifactId,
      )
    ).kind !== 'authorized'
  )
    return null
  const opened = await openShareable(
    db,
    { shareableId: artifactId, viewerUserId: reader.user.id, now: nowIso() },
    (shareable) =>
      shareable
        .leftJoin(
          'artifact_containers',
          'artifact_containers.id',
          'shareables.container_id',
        )
        .select([
          'artifact_containers.id as container_id',
          'artifact_containers.kind as container_kind',
        ]),
  )
  if (opened.kind !== 'open') return null
  const before =
    beforeVersionId === null
      ? null
      : await db
          .selectFrom('versions')
          .select('number')
          .where('id', '=', beforeVersionId)
          .executeTakeFirst()
  const previous = await db
    .selectFrom('versions')
    .leftJoin('version_skills', 'version_skills.version_id', 'versions.id')
    .select('version_skills.skill_shareable_id')
    .where('versions.shareable_id', '=', artifactId)
    .where('versions.status', '=', 'published')
    .where('versions.number', 'is not', null)
    .$if(before?.number != null, (query) =>
      query.where('versions.number', '<', before!.number!),
    )
    .orderBy('versions.number', 'desc')
    .limit(1)
    .executeTakeFirst()
  return {
    projectId:
      opened.shareable.container_kind === 'project'
        ? opened.shareable.container_id
        : null,
    previousSkillId: previous?.skill_shareable_id ?? null,
  }
}

export async function readSkillFile(
  db: Kysely<DB>,
  reader: Pick<SkillReader, 'user' | 'agent'>,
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
  return read.kind === 'ok'
    ? { kind: 'ok', skill, file, bytes: read.bytes }
    : read
}

export type SkillManifest = {
  id: string
  name: string
  frontmatter: Record<string, unknown>
  files: Array<{ path: string; sha256: string; size: number }>
}

type ManifestDraft = Omit<SkillManifest, 'frontmatter'> & {
  entrypoint: SkillFile | null
}

export async function readableSkillManifests(
  db: Kysely<DB>,
  reader: Pick<SkillReader, 'user' | 'agent'>,
  skillId: string | null,
): Promise<SkillManifest[]> {
  const visible = catalogSkills(db, reader, nowIso())
  const rows = await (
    skillId === null ? visible : visible.where('shareables.id', '=', skillId)
  )
    .innerJoin(
      'version_files',
      'version_files.version_id',
      'shareables.current_version_id',
    )
    .select([
      'shareables.id',
      'shareables.workspace_id',
      'skill_versions.name',
      'version_files.path',
      'version_files.sha256',
      'version_files.size_bytes',
      'version_files.mime_type',
      'version_files.r2_key',
    ])
    .orderBy('shareables.id')
    .orderBy('version_files.path')
    .execute()
  const drafts = new Map<string, ManifestDraft>()
  for (const row of rows) {
    const script = isSkillScript(row.path)
    if (script && !scriptsApproved(row.workspace_id, reader.user)) continue
    const draft = drafts.get(row.id) ?? {
      id: row.id,
      name: row.name,
      files: [],
      entrypoint: null,
    }
    draft.files.push({
      path: row.path,
      sha256: row.sha256,
      size: row.size_bytes,
    })
    if (row.path === SKILL_ENTRYPOINT)
      draft.entrypoint = {
        path: row.path,
        sha256: row.sha256,
        size: row.size_bytes,
        mimeType: row.mime_type,
        r2Key: row.r2_key,
        script,
      }
    drafts.set(row.id, draft)
  }
  const manifests = await Promise.all(
    [...drafts.values()].map(async ({ entrypoint, ...draft }) => {
      if (!entrypoint) return null
      const read = await readFileBytes(entrypoint)
      if (read.kind !== 'ok') return null
      const parsed = parseFrontmatter(new TextDecoder().decode(read.bytes))
      return parsed.kind === 'ok'
        ? { ...draft, frontmatter: parsed.frontmatter }
        : null
    }),
  )
  return manifests.filter((manifest) => manifest !== null)
}

export async function skillEntrypointText(
  db: Kysely<DB>,
  reader: Pick<SkillReader, 'user' | 'agent'>,
  skillId: string,
): Promise<string | null> {
  const skill = await loadSkill(db, reader, skillId, null)
  const entrypoint = skill?.files.find((file) => file.path === SKILL_ENTRYPOINT)
  if (!entrypoint) return null
  const read = await readFileBytes(entrypoint)
  return read.kind === 'ok' ? new TextDecoder().decode(read.bytes) : null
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
  reader: Pick<SkillReader, 'user' | 'agent'>,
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

async function recordSkillRead(
  db: Kysely<DB>,
  reader: SkillReader,
  skill: LoadedSkill,
  choice: SkillChoice,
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
      choice,
    })
    .execute()
  return {
    kind: 'ok',
    skill: { ...skill, skillMd: new TextDecoder().decode(read.bytes) },
  }
}

async function recordSkillDecline(
  db: Kysely<DB>,
  reader: SkillReader,
): Promise<void> {
  await db
    .insertInto('skill_declines')
    .values({
      id: nanoid(),
      user_id: reader.user.id,
      surface: reader.surface,
      agent_profile_id: reader.agent?.agentProfileId ?? null,
      declined_at: nowIso(),
    })
    .execute()
}

async function readFileBytes(file: SkillFile): Promise<FileBytesResult> {
  const object = await getArtifact(env.BUCKET, file.r2Key)
  if (!object?.body) return { kind: 'source-unavailable' }
  const bytes = await new Response(object.body).arrayBuffer()
  if ((await computeFileSha256(bytes)) !== file.sha256)
    return { kind: 'hash-mismatch' }
  return { kind: 'ok', bytes }
}

export type VersionSkillLabel =
  | { kind: 'official'; starter: SkillStarterId }
  | { kind: 'catalog' | 'file'; id: string; title: string; version: number }

export async function versionSkillLabels(
  db: Kysely<DB>,
  viewer: SessionUser | null,
  versionIds: ReadonlyArray<string>,
): Promise<Map<string, VersionSkillLabel>> {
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
      'skill_versions.source_url',
      'versions.number',
    ])
    .where('version_skills.version_id', 'in', [...versionIds])
    .execute()
  const officials = rows.flatMap((row) => {
    const starter = officialStarterOf(row.source_url)
    return starter ? [{ versionId: row.version_id, starter: starter.id }] : []
  })
  const labels = new Map<string, VersionSkillLabel>(
    officials.map(({ versionId, starter }) => [
      versionId,
      { kind: 'official', starter },
    ]),
  )
  if (viewer === null) return labels
  const others = rows.filter((row) => !labels.has(row.version_id))
  const skillIds = [...new Set(others.map((row) => row.skill_shareable_id))]
  const now = nowIso()
  const titles = new Map(
    (
      await Promise.all(
        skillIds.map(async (skillId) => {
          const opened = await openShareable(
            db,
            { shareableId: skillId, viewerUserId: viewer.id, now },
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
  const catalogIds = await catalogSkillIds(db, viewer, [...titles.keys()], now)
  for (const row of others) {
    const title = titles.get(row.skill_shareable_id)
    if (row.number === null || title === undefined) continue
    labels.set(row.version_id, {
      kind: catalogIds.has(row.skill_shareable_id) ? 'catalog' : 'file',
      id: row.skill_shareable_id,
      title,
      version: row.number,
    })
  }
  return labels
}

export async function catalogSkillIds(
  db: Kysely<DB>,
  viewer: SessionUser,
  skillIds: ReadonlyArray<string>,
  now: string,
): Promise<Set<string>> {
  if (skillIds.length === 0) return new Set()
  if (!(await isFlagOn('skills', { workspaceId: viewer.workspaceId })))
    return new Set()
  const rows = await catalogSkills(db, { user: viewer, agent: null }, now)
    .select('shareables.id')
    .where('shareables.id', 'in', skillIds)
    .execute()
  return new Set(rows.map((row) => row.id))
}
