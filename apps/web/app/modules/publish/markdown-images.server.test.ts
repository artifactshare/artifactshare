import type { DatabaseSync } from 'node:sqlite'
import type { Kysely } from 'kysely'
import { beforeEach, expect, test, vi } from 'vitest'
import { getArtifactVersions } from '~/services/artifact/artifact-versions.server'
import { getExportAsset } from '~/services/export-source.server'
import { reconcileQuota } from '~/services/reconcile.server'
import { sessionUser } from '~/test/auth-fixtures'
import { seedUser, seedWorkspace } from '~/test/db-seed-fixture'
import { r2OnMemory } from '~/test/r2-on-memory'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'

const refs = vi.hoisted(() => ({
  current: null as DatabaseSync | null,
  bucket: null as R2Bucket | null,
}))
vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  return {
    waitUntil: () => {},
    env: {
      APP_ENV: 'development',
      DB: createD1MockFromSqliteRef(refs),
      get BUCKET() {
        return refs.bucket
      },
    },
  }
})
import { publish } from './index'

const user = sessionUser({
  id: 'u1',
  email: 'u1@example.com',
  name: 'User',
  workspaceId: 'ws1',
  hd: 'example.com',
  selfUploadEnabled: true,
})
const actor = {
  kind: 'human' as const,
  user: { ...user, kind: 'human' as const },
  channel: { via: 'web' as const },
}
const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]

let db: Kysely<DB>

beforeEach(() => {
  const fixture = createMigratedInMemoryDb()
  db = fixture.db
  refs.current = fixture.sqlite
  refs.bucket = r2OnMemory()
  seedWorkspace(fixture.sqlite)
  seedUser(fixture.sqlite, 'u1')
  fixture.sqlite.exec('UPDATE workspaces SET storage_used_bytes = 0')
})

function image(path: string, marker = 0, padding = 0): File {
  return new File(
    [new Uint8Array([...PNG, marker]), new Uint8Array(padding)],
    path,
    { type: 'image/png' },
  )
}

function document(body: string, images?: File[]) {
  return {
    kind: 'file' as const,
    path: 'note.md',
    bytes: new TextEncoder().encode(body),
    mediaType: 'text/markdown',
    ...(images ? { images } : {}),
  }
}

async function create(body: string, images?: File[]) {
  return await publish({
    db,
    actor,
    destination: { kind: 'home' },
    target: { kind: 'create' },
    visibility: 'private',
    notify: { slack: false },
    content: document(body, images),
  })
}

async function created(body: string, images?: File[]) {
  const result = await create(body, images)
  if (result.kind !== 'ok') throw new Error(JSON.stringify(result))
  return result
}

async function updated(artifactId: string, body: string, images?: File[]) {
  const result = await publish({
    db,
    actor,
    target: { kind: 'update', artifactId },
    content: document(body, images),
  })
  if (result.kind !== 'ok') throw new Error(JSON.stringify(result))
  return result.versionId
}

async function imagesOf(versionId: string) {
  const files = await db
    .selectFrom('version_files')
    .select(['path', 'r2_key', 'mime_type'])
    .where('version_id', '=', versionId)
    .orderBy('path')
    .execute()
  return await Promise.all(
    files.map(async (file) => {
      const object = await refs.bucket!.get(file.r2_key)
      const bytes = new Uint8Array(await object!.arrayBuffer())
      return { path: file.path, type: file.mime_type, marker: bytes[8] }
    }),
  )
}

async function storedBytes() {
  const listed = await refs.bucket!.list()
  return listed.objects.reduce((sum, object) => sum + object.size, 0)
}

async function recordedBytes() {
  const row = await db
    .selectFrom('workspaces')
    .select('storage_used_bytes')
    .where('id', '=', 'ws1')
    .executeTakeFirstOrThrow()
  return row.storage_used_bytes
}

const png = (path: string, marker = 0) => ({ path, type: 'image/png', marker })

test('a Markdown artifact keeps its kind and stores the images its body shows', async () => {
  const artifact = await created(
    '![a](images/a.png)\n\n<details>\n<summary>More</summary>\n\n![b](./images/%E5%9B%B3.png "title")\n\n</details>\n\n`![no](images/code.png)`\n\n![web](https://example.com/images/web.png)',
    [
      image('images/a.png', 1),
      image('images/図.png', 2),
      image('images/code.png', 3),
      image('images/web.png', 4),
    ],
  )

  expect(artifact.artifactKind).toBe('markdown_page')
  await expect(imagesOf(artifact.versionId)).resolves.toEqual([
    png('/images/a.png', 1),
    png('/images/図.png', 2),
  ])
  await expect(recordedBytes()).resolves.toBe(await storedBytes())
})

test('a text-only update keeps referenced images, drops the rest, and finds them again later', async () => {
  const both = '![a](images/a.png) ![b](images/b.png)'
  const { id, versionId } = await created(both, [
    image('images/a.png', 1),
    image('images/b.png', 2),
  ])

  const second = await updated(id, 'Rewritten.\n\n![a](images/a.png)')
  await expect(imagesOf(second)).resolves.toEqual([png('/images/a.png', 1)])

  const third = await updated(id, both)
  await expect(imagesOf(third)).resolves.toEqual([
    png('/images/a.png', 1),
    png('/images/b.png', 2),
  ])
  await expect(imagesOf(versionId)).resolves.toHaveLength(2)
  await expect(recordedBytes()).resolves.toBe(await storedBytes())
})

test('names the referenced images it has no file for', async () => {
  const body =
    '![a](images/a.png) ![b](./images/%E5%9B%B3.png) ![web](https://example.com/c.png) `![](images/code.png)`'
  const artifact = await created(body)
  expect(artifact.missingImages).toEqual(['images/a.png', 'images/図.png'])
  const second = await publish({
    db,
    actor,
    target: { kind: 'update', artifactId: artifact.id },
    content: document(body, [image('images/a.png', 1)]),
  })
  expect(second).toMatchObject({ kind: 'ok', missingImages: ['images/図.png'] })
  const third = await publish({
    db,
    actor,
    target: { kind: 'append', artifactId: artifact.id },
    content: { kind: 'append', content: '\n\n![](images/new.png)' },
  })
  expect(third).toMatchObject({
    kind: 'ok',
    missingImages: ['images/図.png', 'images/new.png'],
  })
})

test('an append keeps the images', async () => {
  const { id } = await created('![a](images/a.png)', [image('images/a.png', 1)])
  const result = await publish({
    db,
    actor,
    target: { kind: 'append', artifactId: id },
    content: { kind: 'append', content: '\n\nMore.' },
  })
  if (result.kind !== 'ok') throw new Error(JSON.stringify(result))
  await expect(imagesOf(result.versionId)).resolves.toEqual([
    png('/images/a.png', 1),
  ])
})

test('a new image at the same path changes only the new version', async () => {
  const body = '![a](images/a.png)'
  const { id, versionId } = await created(body, [image('images/a.png', 1)])
  const second = await updated(id, body, [image('images/a.png', 9)])

  await expect(imagesOf(second)).resolves.toEqual([png('/images/a.png', 9)])
  await expect(imagesOf(versionId)).resolves.toEqual([png('/images/a.png', 1)])
})

test('an update keeps an image whose version another update pruned meanwhile', async () => {
  const body = '![a](images/a.png)'
  const { id } = await created(body, [image('images/a.png', 1)])
  await db.updateTable('shareables').set({ retain_versions: 1 }).execute()
  const put = refs.bucket!.put.bind(refs.bucket)
  vi.spyOn(refs.bucket!, 'put').mockImplementationOnce((async (
    key: string,
    ...rest: [ArrayBuffer]
  ) => {
    await updated(id, `${body} second`)
    return await put(key, ...rest)
  }) as R2Bucket['put'])

  const last = await updated(id, `${body} third`)
  await expect(imagesOf(last)).resolves.toEqual([png('/images/a.png', 1)])
})

test('history sizes and quota reconciliation count the images', async () => {
  const body = '![a](images/a.png)'
  const { id } = await created(body, [image('images/a.png', 1, 91)])
  await updated(id, body)
  await expect(recordedBytes()).resolves.toBe(body.length * 2 + 100)

  const history = await getArtifactVersions(db, user, { id })
  if (history.kind !== 'ok') throw new Error('expected history')
  expect(history.data.versions.map((version) => version.size_bytes)).toEqual([
    body.length + 100,
    body.length + 100,
  ])
  expect(history.data.total_size_bytes).toBe((body.length + 100) * 2)

  await db
    .updateTable('workspaces')
    .set({ storage_updated_at: '2026-01-01T00:00:00.000Z' })
    .execute()
  await expect(
    reconcileQuota(db, new Date('2026-06-01T00:00:00.000Z')),
  ).resolves.toMatchObject({ workspaces_checked: 1, diffs_found: 0 })
})

test('export reads an image of the current version', async () => {
  const { id } = await created('![a](images/a.png)', [image('images/a.png', 1)])
  await expect(
    getExportAsset(db, user, { id, path: '/images/a.png' }),
  ).resolves.toMatchObject({ kind: 'ok', contentType: 'image/png' })
})

test.each([
  ['unsupported-type', [new File(['<svg/>'], 'images/a.png')]],
  ['too-large', [image('images/a.png', 1, 10 * 1024 * 1024)]],
  ['invalid-path', [image('../a.png')]],
  ['invalid-path', [image('images/a.png'), image('images/A.png')]],
  [
    'too-many-files',
    Array.from({ length: 51 }, (_, index) => image(`images/${index}.png`)),
  ],
])('refuses %s and stores nothing', async (code, images) => {
  await expect(create('![a](images/a.png)', images)).resolves.toMatchObject({
    kind: 'invalid-image',
    code,
  })
  await expect(storedBytes()).resolves.toBe(0)
  await expect(recordedBytes()).resolves.toBe(0)
})

test('refuses images on HTML', async () => {
  await expect(
    publish({
      db,
      actor,
      destination: { kind: 'home' },
      target: { kind: 'create' },
      visibility: 'private',
      notify: { slack: false },
      content: {
        kind: 'file',
        path: 'page.html',
        bytes: new TextEncoder().encode('<img src="images/a.png">'),
        images: [image('images/a.png')],
      },
    }),
  ).resolves.toMatchObject({ kind: 'invalid-image', code: 'unsupported-type' })
})

test('leaves no object or reserved bytes behind when an image cannot be stored', async () => {
  const put = refs.bucket!.put.bind(refs.bucket)
  vi.spyOn(refs.bucket!, 'put').mockImplementation(((
    key: string,
    ...rest: [ArrayBuffer]
  ) =>
    key.includes('/images/')
      ? Promise.reject(new Error('R2 unavailable'))
      : put(key, ...rest)) as R2Bucket['put'])

  await expect(
    create('![a](images/a.png)', [image('images/a.png')]),
  ).resolves.toEqual({ kind: 'storage-failed' })
  await expect(storedBytes()).resolves.toBe(0)
  await expect(recordedBytes()).resolves.toBe(0)
})
