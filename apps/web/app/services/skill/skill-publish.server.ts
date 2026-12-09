import type { Kysely } from 'kysely'
import { shareableVisibility } from '~/modules/access'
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
  type SkillManifest,
} from './skill-manifest.server'

type SkillPublisher = {
  id: string
  email: string | null
  emailVerified: boolean
  workspaceId: string
  hd: string | null
  selfUploadEnabled?: boolean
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
    }
  | { kind: 'invalid-skill'; path: string; problem: string }
  | { kind: 'self-upload-disabled' }
  | { kind: 'missing-file' }
  | { kind: 'not-a-skill' }
  | { kind: 'key-target-moved' }
  | { kind: 'key-kind-mismatch' }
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
    waitUntil?: (promise: Promise<unknown>) => void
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
  const parsed = parseSkillManifest(
    await skillMd?.text(),
    new Set(files.map((file) => normalizeBundlePath(file.name))),
  )
  if (parsed.kind === 'invalid') return { ...parsed, kind: 'invalid-skill' }
  const manifest = parsed.manifest

  const begun = await beginSkillSession(db, user, manifest, input)
  if (begun.kind !== 'ok') return begun

  for (const file of files) {
    const added = await begun.session.addFile(file)
    if (added.kind !== 'ok') {
      await begun.session.abort()
      return added
    }
  }

  const committed =
    begun.target === 'create'
      ? await begun.session.commit('private')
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
    name: manifest.name,
    folderSha256: begun.session.skillFolderSha256!,
    visibility:
      'visibility' in committed
        ? committed.visibility
        : await shareableVisibility(db, committed.id),
    created: begun.target === 'create',
  }
}

async function beginSkillSession(
  db: Kysely<DB>,
  user: SkillPublisher,
  skill: SkillManifest,
  input: {
    containerId: string | null
    skillId: string | null
    waitUntil?: (promise: Promise<unknown>) => void
  },
): Promise<
  | { kind: 'ok'; target: 'create'; session: StaticSiteBundleCreateSession }
  | { kind: 'ok'; target: 'version'; session: StaticSiteBundleVersionSession }
  | Exclude<PublishSkillResult, { kind: 'ok' }>
> {
  const versionOptions = {
    skill,
    ...(input.waitUntil ? { waitUntil: input.waitUntil } : {}),
  }
  const beginVersion = async (skillId: string, keyId: string | null) => {
    const begun = await beginStaticSiteBundleVersionUploadSession(
      db,
      user,
      skillId,
      keyId,
      versionOptions,
    )
    if (begun.kind === 'copy-forbidden') return { kind: 'not-a-skill' } as const
    if (begun.kind !== 'ok') return begun
    return { kind: 'ok', target: 'version', session: begun.session } as const
  }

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
    { skill },
  )
  if (begun.kind !== 'ok') return begun
  return { kind: 'ok', target: 'create', session: begun.session } as const
}
