import { skillFolderSha256 } from '@artifactshare/contract'
import { sql, type Kysely } from 'kysely'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { nowIso } from '~/lib/datetime'
import { displayName } from '~/lib/team-management'
import {
  openShareable,
  shareableVisibility,
  skillWriterSql,
} from '~/modules/access'
import type { Visibility } from '~/lib/shareable-types'
import {
  isIgnoredStaticSiteUploadPath,
  normalizeBundlePath,
} from '~/lib/static-site-bundle-paths'
import { resolveArtifactKey } from '~/services/artifact/artifact-keys.server'
import {
  beginStaticSiteBundleUploadSession,
  beginStaticSiteBundleVersionUploadSession,
  type StaticSiteBundleCreateSession,
  type StaticSiteBundleVersionSession,
  type StaticSiteBundleUploadSessionResult,
  type StaticSiteBundleVersionUploadSessionResult,
  type UpdateStaticSiteBundleResult,
  type UploadStaticSiteBundleResult,
} from '~/services/static-site/static-site-upload-session.server'
import { checkUploadAccess } from '~/services/upload/upload-access.server'
import type { DB } from '~/types/db'
import {
  SKILL_ENTRYPOINT,
  parseSkillManifest,
  type SkillCopyOrigin,
  type SkillManifestReason,
  type SkillRestoreSource,
  type SkillUploadSource,
  type SkillVersionManifest,
} from './skill-manifest.server'

type SkillPublisher = {
  id: string
  email: string | null
  emailVerified: boolean
  workspaceId: string
  hd: string | null
  selfUploadEnabled?: boolean
}

export type SkillWriteForbidden = {
  kind: 'skill-write-forbidden'
  ownerName: string
}

export async function refuseSkillWrite(
  db: Kysely<DB>,
  user: { id: string; workspaceId: string },
  skillId: string,
): Promise<SkillWriteForbidden | { kind: 'not-found' }> {
  const opened = await openShareable(
    db,
    { shareableId: skillId, viewerUserId: user.id, now: nowIso() },
    (shareable) =>
      shareable
        .innerJoin(
          'users as skill_owner',
          'skill_owner.id',
          'shareables.owner_user_id',
        )
        .select([
          'shareables.artifact_kind',
          'skill_owner.name',
          'skill_owner.email',
          sql<number>`${skillWriterSql(user)}`.as('writer'),
        ]),
  )
  if (
    opened.kind !== 'open' ||
    opened.shareable.artifact_kind !== 'skill' ||
    opened.shareable.writer
  )
    return { kind: 'not-found' }
  return {
    kind: 'skill-write-forbidden',
    ownerName: displayName(opened.shareable),
  }
}

export type PublishSkillResult =
  | {
      kind: 'ok'
      id: string
      versionId: string
      number: number
      name: string
      folderSha256: string
      visibility: Visibility
      created: boolean
      changed: boolean
    }
  | {
      kind: 'invalid-skill'
      path: string
      reason: SkillManifestReason
      problem: string
    }
  | { kind: 'self-upload-disabled' }
  | { kind: 'missing-file' }
  | { kind: 'not-a-skill' }
  | { kind: 'key-target-moved' }
  | { kind: 'key-kind-mismatch' }
  | SkillWriteForbidden
  | Exclude<StaticSiteBundleUploadSessionResult, { kind: 'ok' }>
  | Exclude<
      StaticSiteBundleVersionUploadSessionResult,
      { kind: 'ok' } | { kind: 'copy-forbidden' }
    >
  | Exclude<UploadStaticSiteBundleResult, { kind: 'ok' }>
  | Exclude<UpdateStaticSiteBundleResult, { kind: 'ok' }>

export async function publishSkill(
  db: Kysely<DB>,
  user: SkillPublisher,
  input: {
    files: ReadonlyArray<File>
    containerId: string | null
    skillId: string | null
    source: SkillUploadSource
    sourceUrl?: string | null
    waitUntil?: (promise: Promise<unknown>) => void
    agent?: Extract<CliAuthority, { kind: 'agent' }> | null
  },
): Promise<PublishSkillResult> {
  if (checkUploadAccess(user).kind !== 'allowed')
    return { kind: 'self-upload-disabled' }
  const files = input.files.filter(
    (file) => !isIgnoredStaticSiteUploadPath(file.name),
  )
  if (files.length === 0) return { kind: 'missing-file' }
  if (input.skillId !== null && input.containerId !== null)
    return { kind: 'invalid-container' }

  const skillMd = files.find(
    (file) => normalizeBundlePath(file.name) === SKILL_ENTRYPOINT,
  )
  const parsed = parseSkillManifest(await skillMd?.text())
  if (parsed.kind === 'invalid') return { ...parsed, kind: 'invalid-skill' }
  const manifest = {
    ...parsed.manifest,
    sourceUrl: input.sourceUrl ?? null,
    source: input.source,
  }

  const begun = await beginSkillSession(db, user, manifest, input)
  if (begun.kind !== 'ok') return begun

  const added = await addFilesTogether(begun.session, files)
  if (added.kind !== 'ok') {
    await begun.session.abort()
    return added
  }
  return await commitSkill(
    db,
    user,
    begun,
    manifest.name,
    await skillFolderSha256(begun.session.files),
  )
}

const FILES_AT_ONCE = 6

type AddFileResult = Awaited<ReturnType<SkillSession['session']['addFile']>>

async function addFilesTogether(
  session: SkillSession['session'],
  files: ReadonlyArray<File>,
): Promise<AddFileResult> {
  const queue = [...files]
  let refused: AddFileResult | null = null
  const worker = async () => {
    for (let file = queue.shift(); file && !refused; file = queue.shift()) {
      const added = await session.addFile(file)
      if (added.kind !== 'ok') refused ??= added
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(FILES_AT_ONCE, files.length) }, worker),
  )
  return refused ?? { kind: 'ok' }
}

export type RestorableSkillVersion = {
  versionId: string
  number: number
  name: string
  description: string
  folderSha256: string
  sourceUrl: string | null
}

export async function republishSkillVersion(
  db: Kysely<DB>,
  user: SkillPublisher,
  input: {
    skillId: string
    from: RestorableSkillVersion
    source: SkillRestoreSource
    waitUntil?: (promise: Promise<unknown>) => void
  },
) {
  if (checkUploadAccess(user).kind !== 'allowed')
    return { kind: 'self-upload-disabled' as const }
  const { from } = input
  const begun = await beginSkillVersion(db, user, input.skillId, null, {
    skill: {
      name: from.name,
      description: from.description,
      sourceUrl: from.sourceUrl,
      source: input.source,
      restoredFrom: from.number,
    },
    restoreVersionId: from.versionId,
    ...(input.waitUntil ? { waitUntil: input.waitUntil } : {}),
  })
  if (begun.kind !== 'ok') return begun
  return await commitSkill(db, user, begun, from.name, from.folderSha256)
}

export async function publishSkillCopy(
  db: Kysely<DB>,
  user: SkillPublisher,
  input: {
    containerId: string | null
    from: SkillCopyOrigin & { description: string; folderSha256: string }
  },
) {
  if (checkUploadAccess(user).kind !== 'allowed')
    return { kind: 'self-upload-disabled' as const }
  const { from } = input
  const begun = await beginStaticSiteBundleUploadSession(
    db,
    user,
    input.containerId,
    from.name,
    {
      createdVia: null,
      skill: {
        name: from.name,
        description: from.description,
        sourceUrl: null,
        source: 'copy',
        copiedFrom: {
          shareableId: from.shareableId,
          versionId: from.versionId,
          name: from.name,
          number: from.number,
        },
      },
    },
  )
  if (begun.kind !== 'ok') return begun
  return await commitSkill(
    db,
    user,
    { kind: 'ok', target: 'create', session: begun.session },
    from.name,
    from.folderSha256,
  )
}

type SkillSession =
  | { kind: 'ok'; target: 'create'; session: StaticSiteBundleCreateSession }
  | { kind: 'ok'; target: 'version'; session: StaticSiteBundleVersionSession }

async function commitSkill(
  db: Kysely<DB>,
  user: SkillPublisher,
  begun: SkillSession,
  name: string,
  folderSha256: string,
): Promise<
  | Extract<PublishSkillResult, { kind: 'ok' }>
  | Exclude<
      UploadStaticSiteBundleResult | UpdateStaticSiteBundleResult,
      { kind: 'ok' }
    >
> {
  if (begun.target === 'version') {
    const unchanged = await unchangedSkill(
      db,
      user,
      begun.session.shareableId,
      folderSha256,
    )
    if (unchanged) {
      await begun.session.abort()
      return unchanged
    }
  }

  const committed =
    begun.target === 'create'
      ? await begun.session.commit('project')
      : await begun.session.commitVersion()
  if (committed.kind !== 'ok') return committed

  const number =
    'number' in committed
      ? committed.number
      : (
          await db
            .selectFrom('versions')
            .select('number')
            .where('id', '=', committed.versionId)
            .where('number', 'is not', null)
            .$narrowType<{ number: number }>()
            .executeTakeFirstOrThrow()
        ).number
  return {
    kind: 'ok',
    id: committed.id,
    versionId: committed.versionId,
    number,
    name,
    folderSha256: begun.session.skillFolderSha256!,
    visibility:
      'visibility' in committed
        ? committed.visibility
        : await shareableVisibility(db, committed.id),
    created: begun.target === 'create',
    changed: true,
  }
}

async function unchangedSkill(
  db: Kysely<DB>,
  user: SkillPublisher,
  shareableId: string,
  folderSha256: string,
): Promise<Extract<PublishSkillResult, { kind: 'ok' }> | null> {
  const opened = await openShareable(
    db,
    { shareableId, viewerUserId: user.id, now: nowIso() },
    (shareable) =>
      shareable.select([
        'shareables.current_version_id',
        'shareables.visibility',
      ]),
  )
  const currentVersionId =
    opened.kind === 'open' ? opened.shareable.current_version_id : null
  if (currentVersionId === null) return null
  const current = await db
    .selectFrom('skill_versions')
    .innerJoin('versions', 'versions.id', 'skill_versions.version_id')
    .select([
      'versions.number',
      'skill_versions.name',
      'skill_versions.folder_sha256',
    ])
    .where('skill_versions.version_id', '=', currentVersionId)
    .where('versions.number', 'is not', null)
    .$narrowType<{ number: number }>()
    .executeTakeFirst()
  if (
    !current ||
    opened.kind !== 'open' ||
    current.folder_sha256 !== folderSha256
  )
    return null
  return {
    kind: 'ok',
    id: shareableId,
    versionId: currentVersionId,
    number: current.number,
    name: current.name,
    folderSha256: current.folder_sha256,
    visibility: opened.shareable.visibility,
    created: false,
    changed: false,
  }
}

async function beginSkillSession(
  db: Kysely<DB>,
  user: SkillPublisher,
  skill: SkillVersionManifest,
  input: {
    containerId: string | null
    skillId: string | null
    waitUntil?: (promise: Promise<unknown>) => void
    agent?: Extract<CliAuthority, { kind: 'agent' }> | null
  },
): Promise<SkillSession | Exclude<PublishSkillResult, { kind: 'ok' }>> {
  const scope = input.agent
    ? { authority: input.agent, agentProfileId: input.agent.agentProfileId }
    : {}
  const beginVersion = (skillId: string, keyId: string | null) =>
    beginSkillVersion(db, user, skillId, keyId, {
      skill,
      ...scope,
      ...(input.waitUntil ? { waitUntil: input.waitUntil } : {}),
    })

  if (input.skillId !== null) return await beginVersion(input.skillId, null)

  const resolution = await resolveArtifactKey(
    db,
    user,
    input.containerId,
    skill.name,
    'skill',
  )
  if (resolution.kind === 'update')
    return await beginVersion(resolution.shareableId, resolution.keyId)
  if (resolution.kind !== 'create') return resolution

  const begun = await beginStaticSiteBundleUploadSession(
    db,
    user,
    input.containerId,
    skill.name,
    { createdVia: null, skill, ...scope },
  )
  if (begun.kind !== 'ok') return begun
  return { kind: 'ok', target: 'create', session: begun.session } as const
}

async function beginSkillVersion(
  db: Kysely<DB>,
  user: SkillPublisher,
  skillId: string,
  keyId: string | null,
  options: NonNullable<
    Parameters<typeof beginStaticSiteBundleVersionUploadSession>[4]
  >,
) {
  const begun = await beginStaticSiteBundleVersionUploadSession(
    db,
    user,
    skillId,
    keyId,
    options,
  )
  if (begun.kind === 'copy-forbidden') return { kind: 'not-a-skill' } as const
  if (begun.kind === 'not-found')
    return await refuseSkillWrite(db, user, skillId)
  if (begun.kind !== 'ok') return begun
  return { kind: 'ok', target: 'version', session: begun.session } as const
}
