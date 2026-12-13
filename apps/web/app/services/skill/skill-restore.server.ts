import type { Kysely } from 'kysely'
import { nowIso } from '~/lib/datetime'
import { openShareable } from '~/modules/access'
import type { DB } from '~/types/db'
import { gitHubTreeUrl, type GitHubFolder } from './github-folder.server'
import { republishSkillVersion } from './skill-publish.server'
import { commitInUrl, pinSourceAt } from './skill-source.server'

type RepublishResult = Awaited<ReturnType<typeof republishSkillVersion>>

export type RestoreSkillResult =
  | (Extract<RepublishResult, { kind: 'ok' }> & {
      restoredFrom: number
      source:
        | (GitHubFolder & { commit: string; url: string; follows: boolean })
        | null
      stoppedFollowing: boolean
    })
  | Exclude<RepublishResult, { kind: 'ok' }>
  | { kind: 'version-not-found' }

export async function restoreSkillVersion(
  db: Kysely<DB>,
  user: Parameters<typeof republishSkillVersion>[1],
  input: {
    skillId: string
    number: number
    waitUntil?: (promise: Promise<unknown>) => void
  },
): Promise<RestoreSkillResult> {
  const opened = await openShareable(
    db,
    { shareableId: input.skillId, viewerUserId: user.id, now: nowIso() },
    (shareable) =>
      shareable
        .leftJoin('versions', (join) =>
          join
            .onRef('versions.shareable_id', '=', 'shareables.id')
            .on('versions.number', '=', input.number)
            .on('versions.status', '=', 'published'),
        )
        .leftJoin('skill_versions', 'skill_versions.version_id', 'versions.id')
        .leftJoin(
          'skill_sources',
          'skill_sources.shareable_id',
          'shareables.id',
        )
        .select([
          'shareables.artifact_kind',
          'skill_versions.version_id',
          'skill_versions.name',
          'skill_versions.description',
          'skill_versions.folder_sha256',
          'skill_versions.source_url',
          'skill_sources.repository',
          'skill_sources.path',
          'skill_sources.ref',
          'skill_sources.commit_sha',
          'skill_sources.follows',
        ]),
  )
  if (opened.kind !== 'open' || opened.shareable.artifact_kind !== 'skill')
    return { kind: 'not-found' }
  const row = opened.shareable
  if (
    row.version_id === null ||
    row.name === null ||
    row.description === null ||
    row.folder_sha256 === null
  )
    return { kind: 'version-not-found' }
  const published = await republishSkillVersion(db, user, {
    skillId: input.skillId,
    from: {
      versionId: row.version_id,
      number: input.number,
      name: row.name,
      description: row.description,
      folderSha256: row.folder_sha256,
      sourceUrl: row.source_url,
    },
    source: 'restore',
    ...(input.waitUntil ? { waitUntil: input.waitUntil } : {}),
  })
  if (published.kind !== 'ok') return published
  const following =
    row.repository === null || row.path === null || row.commit_sha === null
      ? null
      : {
          folder: { repository: row.repository, path: row.path, ref: row.ref },
          commit: published.changed
            ? (commitInUrl(row.source_url) ?? row.commit_sha)
            : row.commit_sha,
          follows: row.follows === 1 && !published.changed,
        }
  if (following && published.changed)
    await pinSourceAt(db, input.skillId, following.commit)
  return {
    ...published,
    restoredFrom: input.number,
    source: following && {
      ...following.folder,
      commit: following.commit,
      url: gitHubTreeUrl(following.folder, following.commit),
      follows: following.follows,
    },
    stoppedFollowing: published.changed && row.follows === 1,
  }
}
