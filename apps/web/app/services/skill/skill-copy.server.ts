import type { Kysely } from 'kysely'
import { nowIso } from '~/lib/datetime'
import type { Visibility } from '~/lib/shareable-types'
import { openShareable } from '~/modules/access'
import { resolveArtifactKey } from '~/services/artifact/artifact-keys.server'
import type { DB } from '~/types/db'
import { publishSkillCopy } from './skill-publish.server'

type Copier = Parameters<typeof publishSkillCopy>[1]
type Published = Awaited<ReturnType<typeof publishSkillCopy>>

type SkillCopy = {
  id: string
  versionId: string
  number: number
  name: string
  folderSha256: string
  visibility: Visibility
  created: boolean
  copiedFrom: { id: string; name: string; number: number }
}

export type CopySkillResult =
  | ({ kind: 'ok' } & SkillCopy)
  | { kind: 'not-found' }
  | { kind: 'not-in-workspace' }
  | { kind: 'name-taken'; skill: { id: string; name: string } }
  | { kind: 'key-target-moved' }
  | { kind: 'key-kind-mismatch' }
  | Exclude<Published, { kind: 'ok' }>

type CopyInput = { skillId: string; containerId: string | null }

export async function copySkill(
  db: Kysely<DB>,
  user: Copier,
  input: CopyInput,
): Promise<CopySkillResult> {
  const opened = await openShareable(
    db,
    { shareableId: input.skillId, viewerUserId: user.id, now: nowIso() },
    (shareable) =>
      shareable
        .innerJoin('versions', 'versions.id', 'shareables.current_version_id')
        .innerJoin('skill_versions', 'skill_versions.version_id', 'versions.id')
        .select([
          'shareables.artifact_kind',
          'shareables.workspace_id',
          'versions.id as version_id',
          'versions.number',
          'skill_versions.name',
          'skill_versions.description',
          'skill_versions.folder_sha256',
        ]),
  )
  if (opened.kind !== 'open' || opened.shareable.artifact_kind !== 'skill')
    return { kind: 'not-found' }
  const { number, ...source } = opened.shareable
  if (number === null) return { kind: 'not-found' }
  if (source.workspace_id !== user.workspaceId)
    return { kind: 'not-in-workspace' }

  const taken = await nameTaken(db, user, input, source.name)
  if (taken) return taken
  const published = await publishSkillCopy(db, user, {
    containerId: input.containerId,
    from: {
      shareableId: input.skillId,
      versionId: source.version_id,
      name: source.name,
      number,
      description: source.description,
      folderSha256: source.folder_sha256,
    },
  })
  if (published.kind === 'key-conflict')
    return (await nameTaken(db, user, input, source.name)) ?? published
  if (published.kind !== 'ok') return published
  return {
    kind: 'ok',
    id: published.id,
    versionId: published.versionId,
    number: published.number,
    name: published.name,
    folderSha256: published.folderSha256,
    visibility: published.visibility,
    created: true,
    copiedFrom: { id: input.skillId, name: source.name, number },
  }
}

async function nameTaken(
  db: Kysely<DB>,
  user: Copier,
  input: CopyInput,
  name: string,
): Promise<CopySkillResult | null> {
  const resolution = await resolveArtifactKey(
    db,
    user,
    input.containerId,
    name,
    'skill',
  )
  if (resolution.kind === 'create') return null
  if (resolution.kind !== 'update') return { kind: resolution.kind }
  const earlier = await openShareable(
    db,
    {
      shareableId: resolution.shareableId,
      viewerUserId: user.id,
      now: nowIso(),
    },
    (shareable) =>
      shareable
        .innerJoin('skill_copies', 'skill_copies.shareable_id', 'shareables.id')
        .innerJoin('versions', 'versions.id', 'shareables.current_version_id')
        .innerJoin('skill_versions', 'skill_versions.version_id', 'versions.id')
        .select([
          'shareables.visibility',
          'versions.id as version_id',
          'versions.number',
          'skill_versions.name',
          'skill_versions.folder_sha256',
          'skill_copies.source_name',
          'skill_copies.source_number',
        ])
        .where('skill_copies.source_shareable_id', '=', input.skillId),
  )
  const copy = earlier.kind === 'open' ? earlier.shareable : null
  if (copy?.number == null)
    return { kind: 'name-taken', skill: { id: resolution.shareableId, name } }
  return {
    kind: 'ok',
    id: resolution.shareableId,
    versionId: copy.version_id,
    number: copy.number,
    name: copy.name,
    folderSha256: copy.folder_sha256,
    visibility: copy.visibility,
    created: false,
    copiedFrom: {
      id: input.skillId,
      name: copy.source_name,
      number: copy.source_number,
    },
  }
}
