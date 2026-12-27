import { env } from 'cloudflare:workers'
import { markdownImageSources } from '@artifactshare/viewer-kit/markdown-renderer'
import { sql, type Compilable, type Kysely } from 'kysely'
import { nanoid } from 'nanoid'
import { sniffImageType } from '~/lib/image-type'
import { STATIC_SITE_UPLOAD_LIMITS } from '~/lib/product-contracts'
import { computeFileSha256 } from '~/lib/sha256'
import {
  normalizeBundlePath,
  validatePreparedStaticSitePath,
} from '~/lib/static-site-bundle-paths'
import { deleteArtifact, putArtifact } from '~/services/storage.server'
import type { DB } from '~/types/db'
import { validateBundlePath } from '../../../workers/lib/path-validator'

type StoredImage = {
  id: string
  path: string
  r2_key: string
  mime_type: string
  size_bytes: number
  sha256: string
}

type MarkdownVersion = {
  shareableId: string
  versionId: string
  now: string
  entrypointPath: string
  artifactKind: string
  body: ArrayBuffer
  sizeBytes: number
}

type VersionImages = {
  sent: Array<{ row: StoredImage; bytes: ArrayBuffer }>
  inherited: Array<{ id: string; path: string }>
  sentBytes: number
}

type InvalidImageCode =
  | 'invalid-path'
  | 'too-large'
  | 'too-many-files'
  | 'unsupported-type'

export type InvalidImage = {
  kind: 'invalid-image'
  code: InvalidImageCode
  message: string
}

const NO_IMAGES: VersionImages = { sent: [], inherited: [], sentBytes: 0 }
const LIMITS = STATIC_SITE_UPLOAD_LIMITS

function referencedImagePaths(
  source: string,
  entrypointPath: string,
): Set<string> {
  const base = new URL(encodeURI(entrypointPath), 'https://document.invalid')
  const paths = new Set<string>()
  for (const src of markdownImageSources(source)) {
    const url = URL.parse(src, base)
    if (url?.origin !== base.origin) continue
    const path = decodedPath(url.pathname)
    if (path) paths.add(normalizeBundlePath(path))
  }
  return paths
}

export async function planVersionImages(
  db: Kysely<DB>,
  version: MarkdownVersion,
  sentFiles: ReadonlyArray<File>,
  history: 'new-artifact' | 'existing-artifact',
): Promise<{ kind: 'ok'; images: VersionImages } | InvalidImage> {
  if (version.artifactKind !== 'markdown_page')
    return sentFiles.length === 0
      ? { kind: 'ok', images: NO_IMAGES }
      : invalidImage(
          'unsupported-type',
          'Images can only be attached to Markdown.',
        )
  const stored =
    history === 'new-artifact'
      ? []
      : await storedImages(db, version.shareableId)
  if (sentFiles.length === 0 && stored.length === 0)
    return { kind: 'ok', images: NO_IMAGES }
  if (sentFiles.length > LIMITS.files) return tooManyImages()

  const files = new Map<string, File>()
  const seen = new Set<string>()
  for (const file of sentFiles) {
    const path = normalizeBundlePath(file.name)
    if (
      path === '/' ||
      validateBundlePath(file.name).kind === 'blocked' ||
      validatePreparedStaticSitePath(path, seen)
    )
      return invalidImage(
        'invalid-path',
        `The image path ${path} cannot be used.`,
      )
    if (file.size > LIMITS.fileBytes)
      return invalidImage(
        'too-large',
        `The image ${path} is larger than 10 MB.`,
      )
    seen.add(path.toLowerCase())
    files.set(path, file)
  }

  const referenced = referencedImagePaths(
    new TextDecoder().decode(version.body),
    version.entrypointPath,
  )
  const inherited = stored.filter(
    (image) => referenced.has(image.path) && !files.has(image.path),
  )
  const used = Array.from(files).filter(([path]) => referenced.has(path))
  if (used.length + inherited.length > LIMITS.files) return tooManyImages()
  const sentBytes = used.reduce((sum, [, file]) => sum + file.size, 0)
  const inheritedBytes = inherited.reduce(
    (sum, image) => sum + image.size_bytes,
    0,
  )
  if (version.sizeBytes + sentBytes + inheritedBytes > LIMITS.totalBytes)
    return invalidImage(
      'too-large',
      'The document and its images are larger than 25 MB.',
    )

  const sent = await Promise.all(
    used.map(async ([path, file]) => {
      const bytes = await file.arrayBuffer()
      const mimeType = sniffImageType(new Uint8Array(bytes))
      if (!mimeType) return path
      const id = nanoid()
      return {
        bytes,
        row: {
          id,
          path,
          r2_key: `artifacts/${version.shareableId}/${version.versionId}/images/${id}`,
          mime_type: mimeType,
          size_bytes: bytes.byteLength,
          sha256: await computeFileSha256(bytes),
        },
      }
    }),
  )
  const unreadable = sent.find((image) => typeof image === 'string')
  if (unreadable)
    return invalidImage(
      'unsupported-type',
      `The image ${unreadable} is not a PNG, JPEG, GIF, or WebP file.`,
    )
  return {
    kind: 'ok',
    images: {
      sent: sent.filter((image) => typeof image !== 'string'),
      inherited: inherited.map((image) => ({
        id: nanoid(),
        path: image.path,
      })),
      sentBytes,
    },
  }
}

export async function putVersionObjects(
  version: { r2Key: string; body: ArrayBuffer; contentType: string },
  images: VersionImages,
): Promise<void> {
  const writes = await Promise.allSettled([
    putArtifact(env.BUCKET, version.r2Key, version.body, {
      contentType: version.contentType,
    }),
    ...images.sent.map(({ row, bytes }) =>
      putArtifact(env.BUCKET, row.r2_key, bytes, {
        contentType: row.mime_type,
      }),
    ),
  ])
  if (writes.every((write) => write.status === 'fulfilled')) return
  await deleteVersionObjects(version, images).catch(() => undefined)
  throw new Error('version_objects_not_stored')
}

export async function deleteVersionObjects(
  version: { r2Key: string },
  images: VersionImages,
): Promise<void> {
  const keys = [version.r2Key, ...images.sent.map(({ row }) => row.r2_key)]
  await Promise.all(keys.map((key) => deleteArtifact(env.BUCKET, key)))
}

export function versionImageQueries(
  db: Kysely<DB>,
  version: { shareableId: string; versionId: string; now: string },
  images: VersionImages,
): Compilable<unknown>[] {
  const insert = db
    .insertInto('version_files')
    .columns([
      'id',
      'version_id',
      'path',
      'r2_key',
      'mime_type',
      'size_bytes',
      'sha256',
      'created_at',
    ])
  const versionExists = sql<boolean>`EXISTS (SELECT 1 FROM versions WHERE id = ${version.versionId})`
  const queries: Compilable<unknown>[] = []
  if (images.sent.length > 0) {
    const rows = JSON.stringify(images.sent.map(({ row }) => row))
    const field = <T>(name: keyof StoredImage) =>
      sql<T>`json_extract(sent.value, ${`$.${name}`})`.as(name)
    queries.push(
      insert.expression((eb) =>
        eb
          .selectFrom(sql`json_each(${rows})`.as('sent'))
          .select([
            field<string>('id'),
            sql<string>`${version.versionId}`.as('version_id'),
            field<string>('path'),
            field<string>('r2_key'),
            field<string>('mime_type'),
            field<number>('size_bytes'),
            field<string>('sha256'),
            sql<string>`${version.now}`.as('created_at'),
          ])
          .where(versionExists),
      ),
    )
  }
  if (images.inherited.length > 0) {
    const rows = JSON.stringify(images.inherited)
    queries.push(
      insert.expression((eb) =>
        eb
          .selectFrom(sql`json_each(${rows})`.as('kept'))
          .innerJoin('version_files as source', (join) =>
            join.on(sql<boolean>`source.id = (
              SELECT f.id FROM version_files f
              JOIN versions v ON v.id = f.version_id
              WHERE v.shareable_id = ${version.shareableId}
                AND v.id != ${version.versionId}
                AND v.artifact_kind = 'markdown_page'
                AND v.status = 'published'
                AND f.path = json_extract(kept.value, '$.path')
              ORDER BY v.number DESC LIMIT 1
            )`),
          )
          .select([
            sql<string>`json_extract(kept.value, '$.id')`.as('id'),
            sql<string>`${version.versionId}`.as('version_id'),
            'source.path',
            'source.r2_key',
            'source.mime_type',
            'source.size_bytes',
            'source.sha256',
            sql<string>`${version.now}`.as('created_at'),
          ])
          .where(versionExists),
      ),
    )
  }
  return queries
}

async function storedImages(db: Kysely<DB>, shareableId: string) {
  const rows = await db
    .selectFrom('version_files')
    .innerJoin('versions', 'versions.id', 'version_files.version_id')
    .select(['version_files.path', 'version_files.size_bytes'])
    .where('versions.shareable_id', '=', shareableId)
    .where('versions.artifact_kind', '=', 'markdown_page')
    .where('versions.status', '=', 'published')
    .orderBy('versions.number', 'desc')
    .execute()
  const newest = new Map<string, (typeof rows)[number]>()
  for (const row of rows) if (!newest.has(row.path)) newest.set(row.path, row)
  return Array.from(newest.values())
}

function decodedPath(pathname: string): string | null {
  try {
    return decodeURIComponent(pathname)
  } catch {
    return null
  }
}

function tooManyImages(): InvalidImage {
  return invalidImage(
    'too-many-files',
    `A document can have up to ${LIMITS.files} images.`,
  )
}

function invalidImage(code: InvalidImageCode, message: string): InvalidImage {
  return { kind: 'invalid-image', code, message }
}
