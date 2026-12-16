import { skillFolderSha256 } from '@artifactshare/contract'
import type { Kysely, Selectable } from 'kysely'
import { nowIso } from '~/lib/datetime'
import { isFlagOn } from '~/lib/feature-flags.server'
import { SKILL_UPLOAD_LIMITS } from '~/lib/product-contracts'
import { computeFileSha256 } from '~/lib/sha256'
import {
  isIgnoredStaticSiteUploadPath,
  normalizeBundlePath,
} from '~/lib/static-site-bundle-paths'
import {
  findWritableShareable,
  openShareable,
  shareableOwnerId,
} from '~/modules/access'
import { loadWorkspaceUser } from '~/services/mcp/identity.server'
import type { DB } from '~/types/db'
import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import { parseFollowProblem, type FollowProblem } from '~/lib/skill-source-form'
import { openGitHubRepository, sourceReader } from './github-access.server'
import {
  commitOf,
  downloadGitHubFolder,
  folderAt,
  type GitHubReader,
  type GitHubRefusal,
  gitHubTreeUrl,
  parseGitHubFolder,
  sameGitHubFolder,
  type GitHubFolder,
} from './github-folder.server'
import {
  SKILL_ENTRYPOINT,
  parseSkillManifest,
  type SkillManifestReason,
  type SkillUploadSource,
} from './skill-manifest.server'
import {
  publishSkill,
  refuseSkillWrite,
  republishSkillVersion,
  type PublishSkillResult,
  type SkillWriteForbidden,
} from './skill-publish.server'
import { followsSourcesByDefault } from './workspace-skill-settings.server'
import { isSkillScript, SCRIPT_RUN_STATUSES } from './skill-run-policy.server'

const CHECK_EVERY_MS = 60 * 60 * 1000
const CHECKS_PER_RUN = 10

type Publisher = Parameters<typeof publishSkill>[1]

type SkillSourceProblem =
  | { kind: 'invalid-source' }
  | GitHubRefusal
  | { kind: 'ref-not-found' }
  | { kind: 'folder-not-found' }
  | { kind: 'folder-too-large' }

type SkillSourceView = GitHubFolder & {
  commit: string
  url: string
  follows: boolean
}

export type PublishFromSourceResult =
  | (Extract<PublishSkillResult, { kind: 'ok' }> & {
      source: SkillSourceView | null
      switched?: boolean
    })
  | Exclude<PublishSkillResult, { kind: 'ok' }>
  | SkillSourceProblem

export async function publishSkillFromSource(
  db: Kysely<DB>,
  user: Publisher,
  input: {
    source: string
    containerId: string | null
    skillId: string | null
    follow: boolean | null
    waitUntil?: (promise: Promise<unknown>) => void
  },
  fetcher: typeof fetch = fetch,
): Promise<PublishFromSourceResult> {
  const resolved = await resolveSource(
    db,
    user.workspaceId,
    input.source,
    fetcher,
  )
  if (resolved.kind !== 'ok') return resolved
  const published = await publishCommit(
    db,
    user,
    resolved.folder,
    resolved.commit,
    {
      ...input,
      source: input.skillId === null ? 'github' : 'to',
      sourceUrl: gitHubTreeUrl(resolved.folder, resolved.commit),
    },
    resolved.reader,
  )
  if (published.kind !== 'ok') return published
  const [current, workspaceFollows] = await Promise.all([
    db
      .selectFrom('skill_sources')
      .select(['follows', 'repository', 'path', 'ref'])
      .where('shareable_id', '=', published.id)
      .executeTakeFirst(),
    input.follow === null
      ? followsSourcesByDefault(db, user.workspaceId)
      : input.follow,
  ])
  const follows =
    input.follow ?? (current ? current.follows === 1 : workspaceFollows)
  const now = new Date()
  const settled = {
    checked_at: now.toISOString(),
    problem: null,
    failures: 0,
    next_check_at: nextCheckAt(now, 0),
    followed_version_id: null,
    previous_version_id: null,
    followed_at: null,
    rolled_back_commit: null,
    follows: follows ? 1 : 0,
    newer_commit: null,
    installation_id: resolved.reader.installation?.id ?? null,
  }
  await db
    .insertInto('skill_sources')
    .values({
      shareable_id: published.id,
      repository: resolved.folder.repository,
      path: resolved.folder.path,
      ref: resolved.folder.ref,
      commit_sha: resolved.commit,
      ...settled,
    })
    .onConflict((conflict) =>
      conflict.column('shareable_id').doUpdateSet((eb) => ({
        repository: eb.ref('excluded.repository'),
        path: eb.ref('excluded.path'),
        ref: eb.ref('excluded.ref'),
        commit_sha: eb.ref('excluded.commit_sha'),
        ...settled,
      })),
    )
    .execute()
  return {
    ...published,
    switched: !current || !sameGitHubFolder(current, resolved.folder),
    source: {
      ...resolved.folder,
      commit: resolved.commit,
      url: gitHubTreeUrl(resolved.folder, resolved.commit),
      follows,
    },
  }
}

async function resolveSource(
  db: Kysely<DB>,
  workspaceId: string,
  source: string,
  fetcher: typeof fetch,
): Promise<
  | { kind: 'ok'; folder: GitHubFolder; commit: string; reader: GitHubReader }
  | SkillSourceProblem
> {
  const spec = parseGitHubFolder(source)
  if (!spec) return { kind: 'invalid-source' }
  const opened = await openGitHubRepository(
    db,
    workspaceId,
    spec.repository,
    null,
    fetcher,
  )
  if (opened.kind !== 'ok') return opened
  const resolved = folderAt(spec, opened.refs)
  return resolved.kind === 'ok'
    ? { ...resolved, reader: opened.reader }
    : resolved
}

export type SkillSourcePreview =
  | {
      kind: 'ok'
      name: string
      description: string
      fileCount: number
      scriptCount: number
      url: string
      folder: GitHubFolder
      folderSha256: string
    }
  | SkillSourceProblem
  | {
      kind: 'invalid-skill'
      path: string
      reason: SkillManifestReason
      problem: string
    }

export async function previewSkillSource(
  db: Kysely<DB>,
  workspaceId: string,
  source: string,
  fetcher: typeof fetch = fetch,
): Promise<SkillSourcePreview> {
  const resolved = await resolveSource(db, workspaceId, source, fetcher)
  if (resolved.kind !== 'ok') return resolved
  const downloaded = await downloadGitHubFolder(
    resolved.folder,
    resolved.commit,
    resolved.reader,
  )
  if (downloaded.kind === 'too-large') return { kind: 'folder-too-large' }
  if (downloaded.kind !== 'ok') return downloaded
  const files = downloaded.files.filter(
    (file) => !isIgnoredStaticSiteUploadPath(file.name),
  )
  const skillMd = files.find(
    (file) => normalizeBundlePath(file.name) === SKILL_ENTRYPOINT,
  )
  const parsed = parseSkillManifest(await skillMd?.text())
  if (parsed.kind === 'invalid') return { ...parsed, kind: 'invalid-skill' }
  return {
    kind: 'ok',
    name: parsed.manifest.name,
    description: parsed.manifest.description,
    fileCount: files.length,
    scriptCount: files.filter((file) =>
      isSkillScript(normalizeBundlePath(file.name)),
    ).length,
    url: gitHubTreeUrl(resolved.folder, resolved.commit),
    folder: resolved.folder,
    folderSha256: await skillFolderSha256(
      await Promise.all(
        files.map(async (file) => ({
          path: normalizeBundlePath(file.name),
          sha256: await computeFileSha256(file),
        })),
      ),
    ),
  }
}

export type UpdateToNewerCommitResult =
  | { kind: 'ok'; versionNumber: number; commit: string }
  | { kind: 'no-source' }
  | { kind: 'up-to-date' }
  | Exclude<PublishFromSourceResult, { kind: 'ok' }>

export async function updateSkillToNewerCommit(
  db: Kysely<DB>,
  user: Publisher,
  skillId: string,
  fetcher: typeof fetch = fetch,
): Promise<UpdateToNewerCommitResult> {
  const source = await db
    .selectFrom('skill_sources')
    .selectAll()
    .where('shareable_id', '=', skillId)
    .executeTakeFirst()
  if (!source) return { kind: 'no-source' }
  if (source.newer_commit === null) return { kind: 'up-to-date' }
  const folder = folderOf(source)
  const commit = source.newer_commit
  const reader = await sourceReader(
    db,
    user.workspaceId,
    source.installation_id,
    fetcher,
  )
  if (reader.kind !== 'ok') return reader
  const published = await publishCommit(
    db,
    user,
    folder,
    commit,
    {
      containerId: null,
      skillId,
      source: 'follow',
      sourceUrl: gitHubTreeUrl(folder, commit),
    },
    reader.reader,
  )
  if (published.kind !== 'ok') return published
  await db
    .updateTable('skill_sources')
    .set({
      commit_sha: commit,
      newer_commit: null,
      rolled_back_commit: null,
      problem: null,
    })
    .where('shareable_id', '=', skillId)
    .execute()
  return { kind: 'ok', versionNumber: published.number, commit }
}

export async function setSourceFollows(
  db: Kysely<DB>,
  user: Publisher,
  skillId: string,
  follows: boolean,
): Promise<'ok' | 'not-found' | 'no-source' | SkillWriteForbidden> {
  const writable = await findWritableShareable(
    db,
    user,
    skillId,
    null,
    'version',
  )
  if (!writable) {
    const refused = await refuseSkillWrite(db, user, skillId)
    return refused.kind === 'not-found' ? 'not-found' : refused
  }
  if (writable.artifact_kind !== 'skill') return 'not-found'
  const updated = await db
    .updateTable('skill_sources')
    .set({
      follows: follows ? 1 : 0,
      ...(follows ? { newer_commit: null, next_check_at: nowIso() } : {}),
    })
    .where('shareable_id', '=', skillId)
    .executeTakeFirst()
  return updated.numUpdatedRows > 0n ? 'ok' : 'no-source'
}

export async function stopFollowingSource(
  db: Kysely<DB>,
  shareableId: string,
): Promise<boolean> {
  const deleted = await db
    .deleteFrom('skill_sources')
    .where('shareable_id', '=', shareableId)
    .executeTakeFirst()
  return deleted.numDeletedRows > 0n
}

const HOUR_MS = 60 * 60 * 1000
const LONGEST_WAIT_MS = 24 * HOUR_MS
const WATCH_NEW_VERSION_MS = 7 * 24 * HOUR_MS

export const ROLLBACK_RULE = {
  newRuns: 5,
  failureRate: 0.5,
  worseBy: 0.3,
  previousRuns: 50,
} as const

type SourceRow = Selectable<DB['skill_sources']>
type Check = { problem: FollowProblem | null; failed: boolean }

const UNREACHABLE_CHECKS_BEFORE_PROBLEM = 3

export async function followSkillSources(
  db: Kysely<DB>,
  now: Date,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  await watchFollowedVersions(db, now)
  const due = await db
    .selectFrom('skill_sources')
    .selectAll()
    .where('next_check_at', '<=', now.toISOString())
    .orderBy('next_check_at')
    .limit(CHECKS_PER_RUN)
    .execute()
  for (const source of due) {
    const check = await followOne(db, source, now, fetcher).catch(
      (error: unknown): Check => {
        logErrorDiagnostic('skill_source_check_failed', error)
        return { problem: 'check-failed', failed: true }
      },
    )
    const failures = check.failed ? source.failures + 1 : 0
    await db
      .updateTable('skill_sources')
      .set({
        checked_at: now.toISOString(),
        problem: check.problem,
        failures,
        next_check_at: nextCheckAt(now, failures),
      })
      .where('shareable_id', '=', source.shareable_id)
      .execute()
  }
}

function nextCheckAt(now: Date, failures: number): string {
  const wait = Math.min(CHECK_EVERY_MS * 2 ** failures, LONGEST_WAIT_MS)
  return new Date(now.getTime() + wait).toISOString()
}

async function followOne(
  db: Kysely<DB>,
  source: SourceRow,
  now: Date,
  fetcher: typeof fetch,
): Promise<Check> {
  const owner = await ownerOf(db, source)
  if (!owner) return { problem: 'follower-lost-access', failed: true }
  if (!(await isFlagOn('skills', { workspaceId: owner.workspaceId })))
    return { problem: null, failed: false }
  const opened = await openGitHubRepository(
    db,
    owner.workspaceId,
    source.repository,
    source.installation_id,
    fetcher,
  )
  if (opened.kind !== 'ok') return refusedCheck(source, opened)
  const installationId = opened.reader.installation?.id ?? null
  if (installationId !== source.installation_id)
    await db
      .updateTable('skill_sources')
      .set({ installation_id: installationId })
      .where('shareable_id', '=', source.shareable_id)
      .execute()
  const commit = commitOf(opened.refs, source.ref)
  if (!commit) return { problem: 'ref-not-found', failed: true }
  if (commit === source.commit_sha) return { problem: null, failed: false }
  if (commit === source.rolled_back_commit)
    return { problem: 'rolled-back', failed: false }
  if (source.follows === 0) {
    await db
      .updateTable('skill_sources')
      .set({ newer_commit: commit })
      .where('shareable_id', '=', source.shareable_id)
      .execute()
    return { problem: null, failed: false }
  }
  const folder = folderOf(source)
  const downloaded = await downloadGitHubFolder(folder, commit, opened.reader)
  if (downloaded.kind === 'too-large')
    return { problem: 'folder-too-large', failed: true }
  if (downloaded.kind === 'folder-not-found')
    return { problem: 'folder-not-found', failed: true }
  if (downloaded.kind !== 'ok') return refusedCheck(source, downloaded)
  const problem = await publishFollowedCommit(
    db,
    owner,
    source,
    commit,
    downloaded.files,
    now,
  )
  return { problem, failed: problem !== null }
}

function refusedCheck(source: SourceRow, refusal: GitHubRefusal): Check {
  if (refusal.kind !== 'github-unreachable')
    return { problem: refusal.kind, failed: true }
  return {
    problem:
      source.failures + 1 >= UNREACHABLE_CHECKS_BEFORE_PROBLEM
        ? 'github-unreachable'
        : parseFollowProblem(source.problem),
    failed: true,
  }
}

async function ownerOf(db: Kysely<DB>, source: SourceRow) {
  const ownerId = await shareableOwnerId(db, source.shareable_id)
  return ownerId === null ? null : await loadWorkspaceUser(db, ownerId)
}

function folderOf(source: SourceRow): GitHubFolder {
  return { repository: source.repository, path: source.path, ref: source.ref }
}

async function publishFollowedCommit(
  db: Kysely<DB>,
  publisher: Publisher,
  source: SourceRow,
  commit: string,
  files: ReadonlyArray<File>,
  now: Date,
): Promise<FollowProblem | null> {
  const { previous, published } = await currentVersionOf(
    db,
    publisher,
    source.shareable_id,
  ).then(async (before) => ({
    previous: before,
    published: await publishSkill(db, publisher, {
      files,
      containerId: null,
      skillId: source.shareable_id,
      source: 'follow',
      sourceUrl: gitHubTreeUrl(folderOf(source), commit),
    }),
  }))
  if (published.kind !== 'ok') return followProblemOf(published)
  await db
    .updateTable('skill_sources')
    .set({
      commit_sha: commit,
      rolled_back_commit: null,
      ...(published.changed && previous
        ? {
            followed_version_id: published.versionId,
            previous_version_id: previous.versionId,
            followed_at: now.toISOString(),
          }
        : {}),
    })
    .where('shareable_id', '=', source.shareable_id)
    .execute()
  return null
}

async function currentVersionOf(
  db: Kysely<DB>,
  viewer: { id: string },
  shareableId: string,
): Promise<{ versionId: string } | null> {
  const opened = await openShareable(
    db,
    { shareableId, viewerUserId: viewer.id, now: nowIso() },
    (shareable) => shareable.select(['shareables.current_version_id']),
  )
  return opened.kind === 'open' && opened.shareable.current_version_id
    ? { versionId: opened.shareable.current_version_id }
    : null
}

async function watchFollowedVersions(db: Kysely<DB>, now: Date) {
  const watched = await db
    .selectFrom('skill_sources')
    .selectAll()
    .where('followed_at', 'is not', null)
    .execute()
  for (const source of watched) {
    const verdict = await judgeFollowedVersion(db, source, now)
    if (verdict === 'keep-watching') continue
    if (verdict === 'roll-back') await rollBack(db, source)
    else
      await db
        .updateTable('skill_sources')
        .set({
          followed_version_id: null,
          previous_version_id: null,
          followed_at: null,
        })
        .where('shareable_id', '=', source.shareable_id)
        .execute()
  }
}

async function judgeFollowedVersion(
  db: Kysely<DB>,
  source: SourceRow,
  now: Date,
): Promise<'keep-watching' | 'roll-back' | 'stop-watching'> {
  const owner = await ownerOf(db, source)
  if (
    !owner ||
    !source.followed_version_id ||
    !source.previous_version_id ||
    !source.followed_at
  )
    return 'stop-watching'
  const current = await currentVersionOf(db, owner, source.shareable_id)
  if (current?.versionId !== source.followed_version_id) return 'stop-watching'
  const [fresh, earlier] = await Promise.all([
    failureRate(db, source.followed_version_id, null),
    failureRate(db, source.previous_version_id, ROLLBACK_RULE.previousRuns),
  ])
  if (
    fresh.runs >= ROLLBACK_RULE.newRuns &&
    fresh.rate >= ROLLBACK_RULE.failureRate &&
    fresh.rate >= earlier.rate + ROLLBACK_RULE.worseBy
  )
    return 'roll-back'
  return Date.parse(source.followed_at) + WATCH_NEW_VERSION_MS <= now.getTime()
    ? 'stop-watching'
    : 'keep-watching'
}

const COUNTED_RUNS = SCRIPT_RUN_STATUSES.filter(
  (status) => status !== 'missing-file',
)

async function failureRate(
  db: Kysely<DB>,
  versionId: string,
  limit: number | null,
): Promise<{ runs: number; rate: number }> {
  const query = db
    .selectFrom('skill_runs')
    .select(['status', 'exit_code'])
    .where('version_id', '=', versionId)
    .where('status', 'in', COUNTED_RUNS)
    .orderBy('started_at', 'desc')
  const runs = await (limit === null ? query : query.limit(limit)).execute()
  const failed = runs.filter(
    (run) => run.status !== 'completed' || run.exit_code !== 0,
  ).length
  return {
    runs: runs.length,
    rate: runs.length === 0 ? 0 : failed / runs.length,
  }
}

async function rollBack(db: Kysely<DB>, source: SourceRow) {
  const owner = await ownerOf(db, source)
  const previous = source.previous_version_id
  if (!owner || !previous) return
  const version = await db
    .selectFrom('skill_versions')
    .innerJoin('versions', 'versions.id', 'skill_versions.version_id')
    .select([
      'versions.id as versionId',
      'versions.number',
      'skill_versions.name',
      'skill_versions.description',
      'skill_versions.folder_sha256 as folderSha256',
      'skill_versions.source_url as sourceUrl',
    ])
    .where('skill_versions.version_id', '=', previous)
    .where('versions.number', 'is not', null)
    .$narrowType<{ number: number }>()
    .executeTakeFirst()
  if (!version) return
  const published = await republishSkillVersion(db, owner, {
    skillId: source.shareable_id,
    from: version,
    source: 'rollback',
  })
  if (published.kind !== 'ok') return
  await db
    .updateTable('skill_sources')
    .set({
      rolled_back_commit: source.commit_sha,
      commit_sha: commitInUrl(version.sourceUrl) ?? source.commit_sha,
      followed_version_id: null,
      previous_version_id: null,
      followed_at: null,
      problem: 'rolled-back' satisfies FollowProblem,
    })
    .where('shareable_id', '=', source.shareable_id)
    .execute()
}

export async function pinSourceAt(
  db: Kysely<DB>,
  skillId: string,
  commit: string,
): Promise<void> {
  await db
    .updateTable('skill_sources')
    .set({
      follows: 0,
      commit_sha: commit,
      rolled_back_commit: null,
      newer_commit: null,
      problem: null,
      next_check_at: nowIso(),
    })
    .where('shareable_id', '=', skillId)
    .execute()
}

export function commitInUrl(url: string | null): string | null {
  return /\/tree\/([0-9a-f]{40})(?:\/|$)/u.exec(url ?? '')?.[1] ?? null
}

async function publishCommit(
  db: Kysely<DB>,
  user: Publisher,
  folder: GitHubFolder,
  commit: string,
  input: {
    containerId: string | null
    skillId: string | null
    source: SkillUploadSource
    sourceUrl: string
    waitUntil?: (promise: Promise<unknown>) => void
  },
  reader: GitHubReader,
): Promise<PublishSkillResult | SkillSourceProblem> {
  const downloaded = await downloadGitHubFolder(folder, commit, reader)
  if (downloaded.kind === 'too-large') return { kind: 'folder-too-large' }
  if (downloaded.kind !== 'ok') return downloaded
  return await publishSkill(db, user, { ...input, files: downloaded.files })
}

const SOURCE_PROBLEMS: Record<SkillSourceProblem['kind'], string> = {
  'invalid-source':
    'Give a folder of a GitHub repository as github:owner/repo/path[@ref] or as its https://github.com/owner/repo/tree/ref/path URL.',
  'repository-unavailable':
    'GitHub does not serve the repository to everyone. It may be private, renamed, or deleted; Artifact Share reads public repositories only.',
  'github-app-unavailable':
    'No GitHub account linked to this workspace can read the repository. A workspace admin can install the Artifact Share GitHub App for its owner, or relink or reinstall it, in Settings > Integrations, and give it access to the repository.',
  'github-unreachable':
    'GitHub did not answer this time. Try again in a few minutes.',
  'ref-not-found': 'The repository has no branch, tag, or commit by that name.',
  'folder-not-found': 'The repository has no files in that folder.',
  'folder-too-large': `The folder is larger than ${SKILL_UPLOAD_LIMITS.totalBytes / (1024 * 1024)} MB or has more than ${SKILL_UPLOAD_LIMITS.files} files, which is more than a skill can hold, or the repository is too large to download.`,
}

const FOLLOWER_LOST_ACCESS: ReadonlySet<string> = new Set([
  'not-found',
  'skill-write-forbidden',
  'not-a-skill',
  'self-upload-disabled',
  'workspace-access-revoked',
])

function followProblemOf(
  result: Exclude<PublishSkillResult, { kind: 'ok' }>,
): FollowProblem {
  if (result.kind === 'invalid-skill') return 'invalid-skill'
  if (FOLLOWER_LOST_ACCESS.has(result.kind)) return 'follower-lost-access'
  console.warn('skill_source_publish_failed', { kind: result.kind })
  return 'publish-failed'
}

export function sourceProblemText(
  result: Exclude<PublishFromSourceResult, { kind: 'ok' }>,
): string {
  if (result.kind in SOURCE_PROBLEMS)
    return SOURCE_PROBLEMS[result.kind as SkillSourceProblem['kind']]
  if (result.kind === 'invalid-skill')
    return `The new commit's ${result.path} is not a valid skill: ${result.problem}`
  if (FOLLOWER_LOST_ACCESS.has(result.kind))
    return "The skill's owner can no longer publish it. Transfer it to a person or bot who can, and following goes on under them."
  return `Publishing the new commit failed (${result.kind}).`
}
