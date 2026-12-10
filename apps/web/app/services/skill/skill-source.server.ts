import type { Kysely } from 'kysely'
import { nowIso } from '~/lib/datetime'
import { isFlagOn } from '~/lib/feature-flags.server'
import { loadMcpUser } from '~/services/mcp/identity.server'
import type { DB } from '~/types/db'
import {
  commitOf,
  downloadGitHubFolder,
  fetchGitRefs,
  gitHubTreeUrl,
  parseGitHubFolder,
  resolveGitHubFolder,
  type GitHubFolder,
} from './github-folder.server'
import { publishSkill, type PublishSkillResult } from './skill-publish.server'

const CHECK_EVERY_MS = 60 * 60 * 1000
const CHECKS_PER_RUN = 10

type Publisher = Parameters<typeof publishSkill>[1]

type SkillSourceProblem =
  | { kind: 'invalid-source' }
  | { kind: 'repository-unavailable' }
  | { kind: 'ref-not-found' }
  | { kind: 'folder-not-found' }
  | { kind: 'folder-too-large' }

type SkillSourceView = GitHubFolder & { commit: string; url: string }

export type PublishFromSourceResult =
  | (Extract<PublishSkillResult, { kind: 'ok' }> & {
      source: SkillSourceView | null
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
    waitUntil?: (promise: Promise<unknown>) => void
  },
  fetcher: typeof fetch = fetch,
): Promise<PublishFromSourceResult> {
  const spec = parseGitHubFolder(input.source)
  if (!spec) return { kind: 'invalid-source' }
  const resolved = await resolveGitHubFolder(spec, fetcher)
  if (resolved.kind !== 'ok') return resolved
  const published = await publishCommit(
    db,
    user,
    resolved.folder,
    resolved.commit,
    { ...input, sourceUrl: gitHubTreeUrl(resolved.folder, resolved.commit) },
    fetcher,
  )
  if (published.kind !== 'ok') return published
  await db
    .insertInto('skill_sources')
    .values({
      shareable_id: published.id,
      repository: resolved.folder.repository,
      path: resolved.folder.path,
      ref: resolved.folder.ref,
      commit_sha: resolved.commit,
      follower_id: user.id,
      checked_at: nowIso(),
      problem: null,
    })
    .onConflict((conflict) =>
      conflict.column('shareable_id').doUpdateSet((eb) => ({
        repository: eb.ref('excluded.repository'),
        path: eb.ref('excluded.path'),
        ref: eb.ref('excluded.ref'),
        commit_sha: eb.ref('excluded.commit_sha'),
        follower_id: eb.ref('excluded.follower_id'),
        checked_at: eb.ref('excluded.checked_at'),
        problem: null,
      })),
    )
    .execute()
  return {
    ...published,
    source: {
      ...resolved.folder,
      commit: resolved.commit,
      url: gitHubTreeUrl(resolved.folder, resolved.commit),
    },
  }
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

export async function followSkillSources(
  db: Kysely<DB>,
  now: Date,
  fetcher: typeof fetch = fetch,
): Promise<void> {
  const due = await db
    .selectFrom('skill_sources')
    .selectAll()
    .where(
      'checked_at',
      '<=',
      new Date(now.getTime() - CHECK_EVERY_MS).toISOString(),
    )
    .orderBy('checked_at')
    .limit(CHECKS_PER_RUN)
    .execute()
  for (const source of due) {
    const problem = await followOne(db, source, fetcher).catch(
      (error: unknown) =>
        `The check failed: ${error instanceof Error ? error.message : String(error)}`,
    )
    await db
      .updateTable('skill_sources')
      .set({ checked_at: now.toISOString(), problem })
      .where('shareable_id', '=', source.shareable_id)
      .execute()
  }
}

async function followOne(
  db: Kysely<DB>,
  source: {
    shareable_id: string
    repository: string
    path: string
    ref: string | null
    commit_sha: string
    follower_id: string | null
  },
  fetcher: typeof fetch,
): Promise<string | null> {
  const follower =
    source.follower_id === null
      ? null
      : await loadMcpUser(db, source.follower_id)
  if (!follower)
    return 'The person who set up following no longer has an account here. Publish the skill from its source again to follow it under your name.'
  if (!(await isFlagOn('skills', { workspaceId: follower.workspaceId })))
    return null
  const refs = await fetchGitRefs(source.repository, fetcher)
  if (!refs) return SOURCE_PROBLEMS['repository-unavailable']
  const commit = commitOf(refs, source.ref)
  if (!commit) return SOURCE_PROBLEMS['ref-not-found']
  if (commit === source.commit_sha) return null
  const folder = {
    repository: source.repository,
    path: source.path,
    ref: source.ref,
  }
  const published = await publishCommit(
    db,
    follower,
    folder,
    commit,
    {
      containerId: null,
      skillId: source.shareable_id,
      sourceUrl: gitHubTreeUrl(folder, commit),
    },
    fetcher,
  )
  if (published.kind !== 'ok') return sourceProblemText(published)
  await db
    .updateTable('skill_sources')
    .set({ commit_sha: commit })
    .where('shareable_id', '=', source.shareable_id)
    .execute()
  return null
}

async function publishCommit(
  db: Kysely<DB>,
  user: Publisher,
  folder: GitHubFolder,
  commit: string,
  input: {
    containerId: string | null
    skillId: string | null
    sourceUrl: string
    waitUntil?: (promise: Promise<unknown>) => void
  },
  fetcher: typeof fetch,
): Promise<PublishSkillResult | SkillSourceProblem> {
  const downloaded = await downloadGitHubFolder(folder, commit, fetcher)
  if (downloaded.kind === 'too-large') return { kind: 'folder-too-large' }
  if (downloaded.kind !== 'ok') return downloaded
  return await publishSkill(db, user, { ...input, files: downloaded.files })
}

const SOURCE_PROBLEMS: Record<SkillSourceProblem['kind'], string> = {
  'invalid-source':
    'Give a folder of a GitHub repository as github:owner/repo/path[@ref] or as its https://github.com/owner/repo/tree/ref/path URL.',
  'repository-unavailable':
    'GitHub did not answer for the repository. It may be private, renamed, or deleted; Artifact Share follows public repositories only.',
  'ref-not-found':
    'The repository has no branch, tag, or commit by that name.',
  'folder-not-found': 'The repository has no files in that folder.',
  'folder-too-large':
    'The folder is too large to publish as a skill, or the repository is too large to download.',
}

const FOLLOWER_LOST_ACCESS: ReadonlySet<string> = new Set([
  'not-found',
  'not-a-skill',
  'self-upload-disabled',
  'workspace-access-revoked',
])

export function sourceProblemText(
  result: Exclude<PublishFromSourceResult, { kind: 'ok' }>,
): string {
  if (result.kind in SOURCE_PROBLEMS)
    return SOURCE_PROBLEMS[result.kind as SkillSourceProblem['kind']]
  if (result.kind === 'invalid-skill')
    return `The new commit's ${result.path} is not a valid skill: ${result.problem}`
  if (FOLLOWER_LOST_ACCESS.has(result.kind))
    return 'The person who set up following can no longer publish this skill. Publish it from its source again to follow it under your name.'
  return `Publishing the new commit failed (${result.kind}).`
}
