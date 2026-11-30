import { inventory, type Source } from './search-index/inventory.server'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { createHash } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { createD1BatchDbMock, createD1BatchFixture } from '~/test/d1-batch-mock'
import {
  loadStaticSiteFixture,
  loadStaticSiteFixtureFiles,
} from '~/test/static-site-fixtures'
import type { DB } from '~/types/db'
import { PLAN_STORAGE_QUOTA_BYTES } from '~/lib/billing-prices'
import type { SessionUser } from '~/lib/user'

const storageMock = vi.hoisted(() => ({
  putArtifact: vi.fn(),
  getArtifact: vi.fn(),
  deleteArtifact: vi.fn(),
  deleteArtifacts: vi.fn(),
  deleteArtifactsByPrefix: vi.fn(),
  artifactR2Key: vi.fn(
    (args: { shareableId: string; versionId: string; renderType: string }) =>
      `artifacts/${args.shareableId}/${args.versionId}/${
        args.renderType === 'pdf' || args.renderType === 'video'
          ? 'original'
          : 'index'
      }.${args.renderType === 'video' ? 'mp4' : args.renderType}`,
  ),
  artifactContentType: vi.fn((rt: string) =>
    rt === 'md'
      ? 'text/markdown; charset=utf-8'
      : rt === 'pdf'
        ? 'application/pdf'
        : rt === 'video'
          ? 'video/mp4'
          : 'text/html; charset=utf-8',
  ),
}))

// alphabet をキーに queue を分ける。同一モジュール内に複数の customAlphabet
// generator が共存しても、それぞれ独立して seed できる。
const nanoidMock = vi.hoisted(() => ({
  queues: new Map<string, string[]>(),
  push(alphabet: string, ...ids: string[]) {
    const queue = this.queues.get(alphabet) ?? []
    queue.push(...ids)
    this.queues.set(alphabet, queue)
  },
  reset() {
    this.queues.clear()
  },
}))

const sqliteRef = vi.hoisted(() => ({
  current: null as DatabaseSync | null,
  failNextBatch: false,
  beforeNextBatch: null as
    | ((stmts: Array<{ sql: string; params: unknown[] }>) => Promise<void>)
    | null,
  afterNextBatch: null as (() => Promise<void> | void) | null,
}))
const artifactLiveMock = vi.hoisted(() => ({
  notifyVersionChanged: vi.fn(),
  getByName: vi.fn(),
}))

artifactLiveMock.getByName.mockImplementation(() => ({
  notifyVersionChanged: artifactLiveMock.notifyVersionChanged,
}))

const searchSync = vi.hoisted(() => ({
  enabled: false,
  sync: vi.fn(),
  tasks: [] as Promise<unknown>[],
}))
beforeEach(() => {
  searchSync.enabled = false
  searchSync.tasks = []
  searchSync.sync.mockReset()
})

vi.mock('cloudflare:workers', () => ({
  waitUntil: (promise: Promise<unknown>) => searchSync.tasks.push(promise),
  env: {
    get WORKSPACE_SEARCH_INDEX() {
      return searchSync.enabled
        ? { getByName: () => ({ sync: searchSync.sync }) }
        : undefined
    },
    BUCKET: {},
    ARTIFACT_LIVE: artifactLiveMock,
    DB: createD1BatchDbMock({ sqlite: sqliteRef }),
  },
}))

vi.mock('./storage.server', () => storageMock)
vi.mock('nanoid', async () => {
  const actual = await vi.importActual<typeof import('nanoid')>('nanoid')
  return {
    ...actual,
    customAlphabet: vi.fn((alphabet: string, size: number) => {
      const generateActual = actual.customAlphabet(alphabet, size)
      return () => {
        const queue = nanoidMock.queues.get(alphabet)
        return queue?.shift() ?? generateActual()
      }
    }),
  }
})

import { listCliArtifacts } from './cli-artifacts.server'
import { findWritableShareable } from '~/modules/access'
import { generateUniqueShareableId } from './shareables.server'
import {
  beginStaticSiteBundleVersionUploadSession,
  beginStaticSiteBundleUploadSession,
  type StaticSiteBundleUploadSession,
} from './static-site-upload-session.server'
import {
  canUpdateShareableVersion,
  getOwnedShareableSummary,
  listOwnedArtifactVersions,
  listOwnedShareables,
} from './owned-shareables.server'
import {
  commitDialogChanges,
  listGrants,
  lookupGrantUsers,
} from './shareable-sharing.server'
import {
  editShareableSettings,
  updateShareableMetadata,
} from './shareable-settings.server'
import {
  deleteShareable,
  deleteShareableAllowingProjectManager,
} from './shareable-delete.server'
import {
  listMoveDestinations,
  moveShareableContainer,
} from './shareable-move.server'
import {
  publish as publishArtifact,
  appendShareable,
  createVersion,
  staticSitePublishResponse,
  staticSiteRequestContent,
  uploadShareable,
} from '~/modules/publish'
import { runStaticSiteVersionUpload } from '~/services/static-site-version-upload.server'
import {
  normalizeArtifactKey,
  resolveArtifactKey,
} from './artifact-keys.server'
import { loadCommentAccess } from './comment-access.server'
import { createApiToken, findUserByApiToken } from './api-tokens.server'
import { resolveUploadContainer } from './project-placement.server'
import {
  archiveProjectContainer,
  unarchiveProjectContainer,
} from './project-lifecycle.server'
import { removeWorkspaceMember } from './team-management.server'

const OWNER = {
  id: 'owner-1',
  email: 'owner@example.com',
  emailVerified: true,
  workspaceId: 'ws-a',
  hd: 'example.com',
} as const

async function seed(db: Kysely<DB>, opts: { storageUsedBytes?: number } = {}) {
  await db
    .insertInto('workspaces')
    .values({
      id: 'ws-a',
      hd: 'example.com',
      name: 'Owner workspace',
      created_at: '2026-05-22T00:00:00.000Z',
      plan: 'free',
      storage_quota_bytes: 104857600,
      storage_used_bytes: opts.storageUsedBytes ?? 0,
      storage_updated_at: '2026-05-22T00:00:00.000Z',
    })
    .execute()
  await db
    .insertInto('users')
    .values({
      id: 'owner-1',
      email: 'owner@example.com',
      email_verified: 1,
      name: 'Owner',
      image: null,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
      workspace_id: 'ws-a',
      locale: null,
    })
    .execute()
}

async function seedUser(db: Kysely<DB>, id: string) {
  await db
    .insertInto('users')
    .values({
      id,
      email: `${id}@example.com`,
      email_verified: 1,
      name: id,
      image: null,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
      workspace_id: 'ws-a',
      locale: null,
    })
    .execute()
}

async function seedProjectContainer(db: Kysely<DB>) {
  await db
    .insertInto('artifact_containers')
    .values({
      id: 'project-a',
      workspace_id: 'ws-a',
      kind: 'project',
      owner_user_id: null,
      created_by_id: OWNER.id,
      name: 'Project A',
      description: null,
      archived_at: null,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
    })
    .onConflict((oc) => oc.doNothing())
    .execute()
}

async function seedSlackChannel(db: Kysely<DB>, containerId: string) {
  await db
    .insertInto('slack_workspaces')
    .values({
      id: 'slack-workspace-a',
      team_id: 'slack-team-a',
      team_name: 'Slack workspace A',
      bot_user_id: 'bot-a',
      bot_token: 'token-a',
      installed_by_user_id: OWNER.id,
      installed_at: '2026-05-22T00:00:00.000Z',
      workspace_id: 'ws-a',
    })
    .execute()
  await db
    .insertInto('container_slack_channels')
    .values({
      container_id: containerId,
      webhook_url: 'https://hooks.slack.com/services/T0/B0/secret',
      channel_id: 'channel-a',
      channel_name: 'project-a',
      slack_team_id: 'T0',
      slack_team_name: 'Team A',
      configuration_url: null,
      created_by: OWNER.id,
      updated_by: OWNER.id,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
    })
    .execute()
}

async function seedInboxContainer(db: Kysely<DB>, id = 'owner-inbox') {
  const existing = await db
    .selectFrom('artifact_containers')
    .select('id')
    .where('workspace_id', '=', 'ws-a')
    .where('kind', '=', 'inbox')
    .where('owner_user_id', '=', OWNER.id)
    .executeTakeFirst()
  if (existing) return existing.id

  await db
    .insertInto('artifact_containers')
    .values({
      id,
      workspace_id: 'ws-a',
      kind: 'inbox',
      owner_user_id: OWNER.id,
      created_by_id: OWNER.id,
      name: '未整理',
      description: null,
      archived_at: null,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
    })
    .onConflict((oc) => oc.doNothing())
    .execute()
  return id
}

async function seedProjectShareDefault(
  db: Kysely<DB>,
  id: string,
  email: string,
) {
  await seedProjectContainer(db)
  await db
    .insertInto('project_share_defaults')
    .values({
      id,
      project_container_id: 'project-a',
      email,
      role: 'viewer',
      display_name: null,
      created_by_id: OWNER.id,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
    })
    .execute()
}

// A separate workspace that owns a project the OWNER is invited into as an
// external contributor. Cross-workspace posting must bill THIS workspace.
const EXT_WS = 'ws-ext'
const EXT_PROJECT = 'project-ext'
const EXTERNAL_VIEWER = {
  id: 'ext-admin-1',
  email: 'admin@client.example',
  emailVerified: true,
  workspaceId: EXT_WS,
  hd: 'client.example',
} as const

async function seedExternalProject(
  db: Kysely<DB>,
  opts: {
    posterEmail?: string
    role?: 'viewer' | 'contributor' | 'manager'
    storageQuotaBytes?: number
    storageUsedBytes?: number
    plan?: 'free' | 'plus' | 'team'
    externalPostingEnabled?: boolean
    stripeSubscriptionStatus?: string
  } = {},
) {
  await db
    .insertInto('workspaces')
    .values({
      id: EXT_WS,
      hd: 'client.example',
      name: 'External workspace',
      created_at: '2026-05-22T00:00:00.000Z',
      plan: opts.plan ?? 'plus',
      external_posting_enabled:
        opts.externalPostingEnabled === undefined
          ? opts.plan === 'free'
            ? 0
            : 1
          : opts.externalPostingEnabled
            ? 1
            : 0,
      stripe_subscription_status: opts.stripeSubscriptionStatus ?? 'none',
      storage_quota_bytes: opts.storageQuotaBytes ?? 104857600,
      storage_used_bytes: opts.storageUsedBytes ?? 0,
      storage_updated_at: '2026-05-22T00:00:00.000Z',
    })
    .execute()
  await db
    .insertInto('users')
    .values({
      id: 'ext-admin-1',
      email: 'admin@client.example',
      email_verified: 1,
      name: 'Ext Admin',
      image: null,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
      workspace_id: EXT_WS,
      locale: null,
    })
    .execute()
  await db
    .insertInto('artifact_containers')
    .values({
      id: EXT_PROJECT,
      workspace_id: EXT_WS,
      kind: 'project',
      owner_user_id: null,
      created_by_id: 'ext-admin-1',
      name: 'External Project',
      description: null,
      archived_at: null,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
    })
    .execute()
  await db
    .insertInto('project_share_defaults')
    .values({
      id: 'psd-ext-1',
      project_container_id: EXT_PROJECT,
      email: opts.posterEmail ?? OWNER.email,
      role: opts.role ?? 'contributor',
      display_name: null,
      created_by_id: 'ext-admin-1',
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
    })
    .execute()
}

async function seedExternalContributorFiller(db: Kysely<DB>, userId: string) {
  await db
    .insertInto('users')
    .values({
      id: userId,
      email: `${userId}@client.example`,
      email_verified: 1,
      name: userId,
      image: null,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
      workspace_id: EXT_WS,
      locale: null,
    })
    .execute()
  await db
    .insertInto('workspace_members')
    .values({
      workspace_id: EXT_WS,
      user_id: userId,
      role: 'member',
      status: 'active',
      first_contributed_at: '2026-05-22T00:00:00.000Z',
      last_contributed_at: '2026-05-22T00:00:00.000Z',
      pending_uploads: 0,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
    })
    .execute()
}

async function seedContributor(db: Kysely<DB>, userId: string) {
  await db
    .insertInto('workspace_members')
    .values({
      workspace_id: 'ws-a',
      user_id: userId,
      role: 'member',
      status: 'active',
      first_contributed_at: '2026-05-22T00:00:00.000Z',
      last_contributed_at: '2026-05-22T00:00:00.000Z',
      pending_uploads: 0,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
    })
    .execute()
}

async function seedProjectShareableWithVersions(
  db: Kysely<DB>,
  args: {
    shareableId: string
    ownerUserId: string
    visibility: 'private' | 'project' | 'workspace'
    name?: string
    sizeBytes?: number
    storageUsedBytes?: number
  },
) {
  const sizeBytes = args.sizeBytes ?? 1200
  await db
    .updateTable('workspaces')
    .set({
      storage_used_bytes: args.storageUsedBytes ?? sizeBytes,
      storage_updated_at: '2026-05-22T00:00:00.000Z',
    })
    .where('id', '=', EXT_WS)
    .execute()
  await db
    .insertInto('shareables')
    .values({
      id: args.shareableId,
      workspace_id: EXT_WS,
      owner_user_id: args.ownerUserId,
      slug: null,
      name: args.name ?? 'poster.html',
      derived_title: 'Poster doc',
      title_override: null,
      description: null,
      artifact_kind: 'html_page',
      visibility: args.visibility,
      current_version_id: `${args.shareableId}-v1`,
      view_count: 0,
      container_id: EXT_PROJECT,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
      last_accessed_at: null,
    })
    .execute()
  await db
    .insertInto('versions')
    .values({
      id: `${args.shareableId}-v1`,
      shareable_id: args.shareableId,
      artifact_kind: 'html_page',
      status: 'published',
      entrypoint_path: '/poster.html',
      r2_key: `${EXT_WS}/${args.shareableId}/v1/poster.html`,
      size_bytes: sizeBytes,
      sha256: 'sha-poster',
      created_by_id: args.ownerUserId,
      created_at: '2026-05-22T00:00:00.000Z',
      published_at: '2026-05-22T00:00:00.000Z',
    })
    .execute()
}

async function seedShareableWithVersions(
  db: Kysely<DB>,
  args: {
    shareableId: string
    artifactKind?:
      | 'html_page'
      | 'markdown_page'
      | 'static_site'
      | 'pdf'
      | 'video'
    name?: string
    derivedTitle?: string | null
    versions: Array<{ id: string; r2Key: string; sizeBytes: number }>
  },
) {
  const containerId = await seedInboxContainer(db)
  await db
    .insertInto('shareables')
    .values({
      id: args.shareableId,
      workspace_id: 'ws-a',
      owner_user_id: 'owner-1',
      slug: null,
      name: args.name ?? 'doc.html',
      derived_title: args.derivedTitle ?? 'Doc',
      title_override: null,
      description: null,
      artifact_kind: args.artifactKind ?? 'html_page',
      visibility: 'private',
      current_version_id: args.versions[0]?.id ?? null,
      view_count: 0,
      container_id: containerId,
      created_at: '2026-05-22T00:00:00.000Z',
      updated_at: '2026-05-22T00:00:00.000Z',
      last_accessed_at: null,
    })
    .execute()

  for (const v of args.versions) {
    await db
      .insertInto('versions')
      .values({
        id: v.id,
        shareable_id: args.shareableId,
        artifact_kind: args.artifactKind ?? 'html_page',
        status: 'published',
        entrypoint_path: '/doc.html',
        r2_key: v.r2Key,
        size_bytes: v.sizeBytes,
        sha256: 'sha-fake',
        created_by_id: 'owner-1',
        created_at: '2026-05-22T00:00:00.000Z',
        published_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()
  }
}

function numberedEmails(count: number): string[] {
  return Array.from(
    { length: count },
    (_, index) => `person-${index + 1}@example.com`,
  )
}

async function insertGrants(
  db: Kysely<DB>,
  shareableId: string,
  emails: ReadonlyArray<string>,
) {
  for (let index = 0; index < emails.length; index += 25) {
    await db
      .insertInto('shareable_grants')
      .values(
        emails.slice(index, index + 25).map((email) => ({
          shareable_id: shareableId,
          granted_email: email,
          granted_at: '2026-05-22T00:00:00.000Z',
          granted_by: OWNER.id,
        })),
      )
      .execute()
  }
}

function htmlFile(name: string, body: string): File {
  return new File([body], name, { type: 'text/html' })
}

function siteFile(path: string, size: number, type = 'text/plain'): File {
  return new File([new Uint8Array(size)], path, { type })
}

function siteTextFile(path: string, body: string, type = 'text/plain'): File {
  return new File([body], path, { type })
}

function fakeSiteFile(path: string, size: number, type = 'text/plain'): File {
  return {
    name: path,
    size,
    type,
    arrayBuffer: vi.fn(async () => {
      throw new Error('arrayBuffer should not be called')
    }),
  } as unknown as File
}

async function withMutedConsoleWarn<T>(fn: () => Promise<T>): Promise<T> {
  const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  try {
    return await fn()
  } finally {
    warnSpy.mockRestore()
  }
}

const ID_ALPHABET = '0123456789abcdefghijklmnopqrstuvwxyz'
const MB = 1024 * 1024

async function appendAs(
  db: Kysely<DB>,
  user: Parameters<typeof appendShareable>[1],
  shareableId: string,
  content: string,
  options: {
    authority?: CliAuthority | null
    waitUntil?: (promise: Promise<unknown>) => void
  } = {},
) {
  const authority = options.authority ?? null
  const writable = await findWritableShareable(
    db,
    user,
    shareableId,
    authority,
    'version',
  )
  if (!writable) return { kind: 'not-found' } as const
  return await appendShareable(db, user, writable, content, {
    authority,
    ...(options.waitUntil ? { waitUntil: options.waitUntil } : {}),
  })
}

describe('uploadShareable', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    const fixture = createD1BatchFixture({ sqlite: sqliteRef })
    db = fixture.db
    sqliteRef.current = fixture.sqlite
    sqliteRef.failNextBatch = false
    sqliteRef.beforeNextBatch = null
    sqliteRef.afterNextBatch = null
    nanoidMock.reset()
    artifactLiveMock.getByName.mockClear()
    artifactLiveMock.notifyVersionChanged.mockClear()
    storageMock.putArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifacts.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifactsByPrefix.mockReset().mockResolvedValue(undefined)
    await seed(db)
  })

  afterEach(async () => {
    await db.destroy()
    sqliteRef.current = null
    sqliteRef.beforeNextBatch = null
    sqliteRef.afterNextBatch = null
  })

  test.each(['html', 'md', 'static_site'])(
    'personal Home %s rejects workspace without creating rows and creates exactly one private version',
    async (kind) => {
      const user = { ...OWNER, hd: null, msTenantId: null }
      await db
        .updateTable('workspaces')
        .set({ hd: null })
        .where('id', '=', OWNER.workspaceId)
        .execute()
      const publish = async (visibility: 'workspace' | 'private') => {
        const file = new File(
          [kind === 'md' ? '# Report' : '<h1>Report</h1>'],
          kind === 'md' ? 'report.md' : 'index.html',
          { type: kind === 'md' ? 'text/markdown' : 'text/html' },
        )
        if (kind !== 'static_site')
          return await uploadShareable(db, user, {
            file: file,
            visibility: visibility,
          })
        const form = new FormData()
        form.set('visibility', visibility)
        form.set('file', file)
        return await staticSiteRequestContent(
          new Request(
            'https://example.com/api/shareables/uploads?artifact_kind=static_site',
            { method: 'POST', body: form },
          ),
          { expectedContainerId: null },
        ).session.publish({
          db,
          user,
          authority: null,
          target: { kind: 'create' },
          containerId: null,
          idempotencyKey: null,
          touchArtifactKeyId: null,
        })
      }
      expect(await publish('workspace')).toMatchObject({
        kind: 'workspace-unavailable',
      })
      expect(
        await db.selectFrom('shareables').selectAll().execute(),
      ).toHaveLength(0)
      expect(
        await db.selectFrom('versions').selectAll().execute(),
      ).toHaveLength(0)
      expect(await publish('private')).toMatchObject({
        kind: 'ok',
        visibility: 'private',
      })
      expect(
        await db.selectFrom('shareables').select('visibility').execute(),
      ).toEqual([{ visibility: 'private' }])
      expect(
        await db.selectFrom('versions').selectAll().execute(),
      ).toHaveLength(1)
    },
  )

  test('records a link-visible file creation in the durable ledger', async () => {
    await db
      .updateTable('workspaces')
      .set({ link_sharing_enabled: 1 })
      .where('id', '=', 'ws-a')
      .execute()

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('linked.html', '<p>linked</p>'),
      visibility: 'link',
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    await expect(
      db
        .selectFrom('link_publications')
        .select(['shareable_id', 'latest_published_at'])
        .where('shareable_id', '=', result.id)
        .executeTakeFirst(),
    ).resolves.toEqual({
      shareable_id: result.id,
      latest_published_at: expect.any(String),
    })
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('returns quota-exceeded and short-circuits before file.arrayBuffer / putArtifact when over quota', async () => {
    await db
      .updateTable('workspaces')
      .set({ storage_used_bytes: 104857600 - 10 })
      .where('id', '=', OWNER.workspaceId)
      .execute()

    const file = htmlFile('big.html', '<p>'.repeat(100))
    const arrayBufferSpy = vi.spyOn(file, 'arrayBuffer')

    const result = await uploadShareable(db, OWNER, {
      file: file,
      visibility: 'private',
    })

    expect(result).toEqual({ kind: 'quota-exceeded' })
    expect(arrayBufferSpy).not.toHaveBeenCalled()
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test.each([
    ['report.pdf', '%PDF-1.4\n%synthetic\n'],
    ['REPORT.PDF', '%PDF-1.4\n%synthetic\n'],
    // Magic only classifies the file; a corrupt body is the viewer's concern.
    ['corrupt.pdf', '%PDF-\u0000ÿ garbage'],
  ])(
    'stores %s with PDF magic as one original pdf object',
    async (name, text) => {
      const bytes = new TextEncoder().encode(text)
      const result = await uploadShareable(db, OWNER, {
        file: new File([bytes], name, { type: '' }),
        visibility: 'private',
      })

      expect(result).toMatchObject({ kind: 'ok', artifactKind: 'pdf' })
      if (result.kind !== 'ok') return
      expect(storageMock.putArtifact).toHaveBeenCalledTimes(1)
      const [, key, body, options] = storageMock.putArtifact.mock.calls[0]!
      expect(key).toBe(
        `artifacts/${result.id}/${result.versionId}/original.pdf`,
      )
      expect(new Uint8Array(body as ArrayBuffer)).toEqual(bytes)
      expect(options).toEqual({ contentType: 'application/pdf' })
      await expect(
        db
          .selectFrom('versions')
          .select(['artifact_kind', 'r2_key', 'size_bytes', 'sha256'])
          .where('id', '=', result.versionId)
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({
        artifact_kind: 'pdf',
        r2_key: key,
        size_bytes: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('base64url'),
      })
      await expect(
        db
          .selectFrom('shareables')
          .select(['artifact_kind', 'name', 'derived_title'])
          .where('id', '=', result.id)
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({ artifact_kind: 'pdf', name, derived_title: null })
    },
  )

  test.each([
    ['fake.pdf', 'application/pdf', '<p>not a pdf</p>'],
    ['report.bin', 'application/pdf', '%PDF-1.4\n%synthetic\n'],
  ])(
    'rejects %s (%s) as unsupported without persistence',
    async (name, type, text) => {
      const result = await uploadShareable(db, OWNER, {
        file: new File([text], name, { type }),
        visibility: 'private',
      })

      expect(result).toEqual({ kind: 'unsupported-type' })
      expect(storageMock.putArtifact).not.toHaveBeenCalled()
      expect(
        await db.selectFrom('shareables').selectAll().execute(),
      ).toHaveLength(0)
      expect(
        await db
          .selectFrom('workspaces')
          .select('storage_used_bytes')
          .where('id', '=', OWNER.workspaceId)
          .executeTakeFirstOrThrow(),
      ).toEqual({ storage_used_bytes: 0 })
    },
  )

  test('stores text under a .pdf name by its MIME type, not as a PDF', async () => {
    const result = await uploadShareable(db, OWNER, {
      file: new File(['# Notes\n'], 'deck.pdf', { type: 'text/markdown' }),
      visibility: 'private',
    })

    expect(result).toMatchObject({ kind: 'ok' })
    if (result.kind !== 'ok') return
    await expect(
      db
        .selectFrom('shareables')
        .select('artifact_kind')
        .where('id', '=', result.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ artifact_kind: 'markdown_page' })
  })

  test('rejects a pdf over the 25 MiB single-artifact limit as too-large', async () => {
    const bytes = new Uint8Array(25 * MB + 1)
    bytes.set(new TextEncoder().encode('%PDF-1.4\n'))
    const result = await uploadShareable(db, OWNER, {
      file: new File([bytes], 'big.pdf', { type: 'application/pdf' }),
      visibility: 'private',
    })

    expect(result).toEqual({ kind: 'too-large' })
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  // A synthetic ISO base media header: an ftyp box at offset 0, its type at
  // bytes 4-7, followed by bytes that are not a playable movie.
  const mp4Bytes = (tail = 'synthetic movie body') =>
    new Uint8Array([
      0,
      0,
      0,
      0x18,
      ...new TextEncoder().encode('ftypisom'),
      0,
      0,
      2,
      0,
      ...new TextEncoder().encode('isommp41'),
      ...new TextEncoder().encode(tail),
      0xff,
      0x00,
    ])

  test.each(['demo.mp4', 'Screen Recording.MP4'])(
    'stores %s with an ftyp box as one original video object',
    async (name) => {
      const bytes = mp4Bytes()
      const result = await uploadShareable(db, OWNER, {
        file: new File([bytes], name, { type: '' }),
        visibility: 'private',
      })

      expect(result).toMatchObject({ kind: 'ok', artifactKind: 'video' })
      if (result.kind !== 'ok') return
      expect(storageMock.putArtifact).toHaveBeenCalledTimes(1)
      const [, key, body, options] = storageMock.putArtifact.mock.calls[0]!
      expect(key).toBe(
        `artifacts/${result.id}/${result.versionId}/original.mp4`,
      )
      expect(new Uint8Array(body as ArrayBuffer)).toEqual(bytes)
      expect(options).toEqual({ contentType: 'video/mp4' })
      await expect(
        db
          .selectFrom('versions')
          .select(['artifact_kind', 'r2_key', 'size_bytes', 'sha256'])
          .where('id', '=', result.versionId)
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({
        artifact_kind: 'video',
        r2_key: key,
        size_bytes: bytes.byteLength,
        sha256: createHash('sha256').update(bytes).digest('base64url'),
      })
      // Binary bytes are never decoded for a title; the file name is shown.
      await expect(
        db
          .selectFrom('shareables')
          .select(['artifact_kind', 'name', 'derived_title'])
          .where('id', '=', result.id)
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({ artifact_kind: 'video', name, derived_title: null })
    },
  )

  test.each([
    ['fake.mp4', 'video/mp4', 'not a movie at all'],
    ['short.mp4', 'video/mp4', '\0\0\0\x18ftyp'.slice(0, 7)],
    ['demo.mov', 'video/mp4', mp4Bytes()],
  ])(
    'rejects %s (%s) as unsupported without persistence',
    async (name, type, content) => {
      const result = await uploadShareable(db, OWNER, {
        file: new File([content], name, { type }),
        visibility: 'private',
      })

      expect(result).toEqual({ kind: 'unsupported-type' })
      expect(storageMock.putArtifact).not.toHaveBeenCalled()
      expect(
        await db.selectFrom('shareables').selectAll().execute(),
      ).toHaveLength(0)
    },
  )

  test('stores text under a .mp4 name by its MIME type, not as a video', async () => {
    const result = await uploadShareable(db, OWNER, {
      file: new File(['# Notes\n'], 'notes.mp4', { type: 'text/markdown' }),
      visibility: 'private',
    })

    expect(result).toMatchObject({ kind: 'ok' })
    if (result.kind !== 'ok') return
    await expect(
      db
        .selectFrom('shareables')
        .select('artifact_kind')
        .where('id', '=', result.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ artifact_kind: 'markdown_page' })
  })

  test('rejects a video over the 25 MiB single-artifact limit as too-large', async () => {
    const bytes = new Uint8Array(25 * MB + 1)
    bytes.set(mp4Bytes())
    const result = await uploadShareable(db, OWNER, {
      file: new File([bytes], 'long.mp4', { type: 'video/mp4' }),
      visibility: 'private',
    })

    expect(result).toEqual({ kind: 'too-large' })
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('uses the workspace team quota instead of the free user quota', async () => {
    await db
      .updateTable('workspaces')
      .set({
        plan: 'team',
        storage_quota_bytes: 53687091200,
        storage_used_bytes: 104857600 - 10,
      })
      .where('id', '=', OWNER.workspaceId)
      .execute()

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('team.html', '<p>'.repeat(100)),
      visibility: 'private',
    })

    expect(result.kind).toBe('ok')
    expect(storageMock.putArtifact).toHaveBeenCalledTimes(1)
  })

  test('allows team workspaces with active subscriptions to exceed quota', async () => {
    await db
      .updateTable('workspaces')
      .set({
        plan: 'team',
        stripe_subscription_status: 'active',
        storage_quota_bytes: 104857600,
        storage_used_bytes: 104857600 - 10,
      })
      .where('id', '=', OWNER.workspaceId)
      .execute()

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('team-overage.html', '<p>'.repeat(100)),
      visibility: 'private',
    })

    expect(result.kind).toBe('ok')
    expect(storageMock.putArtifact).toHaveBeenCalledTimes(1)
    const workspaceRow = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirst()
    expect(workspaceRow?.storage_used_bytes).toBeGreaterThan(104857600)
  })

  test('allows plus workspaces with active subscriptions to exceed quota', async () => {
    await db
      .updateTable('workspaces')
      .set({
        plan: 'plus',
        stripe_subscription_status: 'active',
        storage_quota_bytes: 104857600,
        storage_used_bytes: 104857600 - 10,
      })
      .where('id', '=', OWNER.workspaceId)
      .execute()

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('plus-overage.html', '<p>'.repeat(100)),
      visibility: 'private',
    })

    expect(result.kind).toBe('ok')
    expect(storageMock.putArtifact).toHaveBeenCalledTimes(1)
  })

  test('rejects plus workspaces without active subscriptions at quota', async () => {
    await db
      .updateTable('workspaces')
      .set({
        plan: 'plus',
        stripe_subscription_status: 'none',
        storage_used_bytes: PLAN_STORAGE_QUOTA_BYTES.plus - 10,
      })
      .where('id', '=', OWNER.workspaceId)
      .execute()

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('inactive-plus-full.html', '<p>'.repeat(100)),
      visibility: 'private',
    })

    expect(result).toEqual({ kind: 'quota-exceeded' })
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('rejects team workspaces without active subscription at storage quota', async () => {
    await db
      .updateTable('workspaces')
      .set({
        plan: 'team',
        stripe_subscription_status: 'none',
        storage_used_bytes: PLAN_STORAGE_QUOTA_BYTES.team - 10,
      })
      .where('id', '=', OWNER.workspaceId)
      .execute()

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('team-no-sub.html', '<p>'.repeat(100)),
      visibility: 'private',
    })

    expect(result).toEqual({ kind: 'quota-exceeded' })
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('rejects the fourth contributor at an injected guardrail before writing to R2', async () => {
    for (const id of ['u2', 'u3', 'u4']) {
      await seedUser(db, id)
      await seedContributor(db, id)
    }
    await seedUser(db, 'u5')

    const result = await uploadShareable(
      db,
      { id: 'u5', emailVerified: true, workspaceId: 'ws-a', hd: 'example.com' },
      {
        file: htmlFile('fourth.html', '<p>blocked</p>'),
        visibility: 'private',
        grantEmails: [],
        containerId: null,
        stableKey: null,
        contributorGuardrailLimit: 3,
      },
    )

    expect(result).toEqual({ kind: 'contributor-limit-exceeded' })
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('bots bypass the contributor guardrail and never enter the denominator', async () => {
    for (const id of ['u2', 'u3', 'u4']) {
      await seedUser(db, id)
      await seedContributor(db, id)
    }
    await db
      .insertInto('users')
      .values({
        id: 'bot1',
        email: 'bot-abc@bots.artifactshare.invalid',
        email_verified: 1,
        name: 'Bot',
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
        workspace_id: 'ws-a',
        kind: 'bot',
      })
      .execute()
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: 'bot1',
        role: 'member',
        status: 'active',
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()

    // The guardrail limit is already saturated by three humans; the bot's
    // upload still succeeds and neither reserves nor finalizes a slot.
    await seedProjectContainer(db)
    sqliteRef.current!
      .exec(`INSERT INTO agent_profiles (id,user_id,workspace_id,created_at) VALUES ('bot-profile','bot1','ws-a','2026-01-01');
INSERT INTO cli_family_authorities (family_id,user_id,preset,workspace_id,project_id,project_name_snapshot,agent_profile_id,status,created_at,updated_at) VALUES ('bot-family','bot1','agent','ws-a','project-a','Project','bot-profile','active','2026-01-01','2026-01-01');
INSERT INTO cli_refresh_credentials (id,user_id,token_hash,family_id,expires_at,created_at) VALUES ('bot-family','bot1','bot-family-hash','bot-family','2099-01-01','2026-01-01');
INSERT INTO bot_destination_projects (family_id,project_id,project_name_snapshot,created_at) VALUES ('bot-family','project-a','Project','2026-01-01');`)
    const result = await uploadShareable(
      db,
      {
        id: 'bot1',
        emailVerified: true,
        workspaceId: 'ws-a',
        hd: 'example.com',
      },
      {
        file: htmlFile('bot.html', '<p>bot upload</p>'),
        visibility: 'private',
        grantEmails: [],
        containerId: 'project-a',
        stableKey: null,
        contributorGuardrailLimit: 3,
        authority: {
          kind: 'agent',
          familyId: 'bot-family',
          workspaceId: 'ws-a',
          projectId: 'project-a',
          projectNameSnapshot: 'Project A',
          agentProfileId: 'bot-profile',
        },
      },
    )
    expect(result.kind).toBe('ok')

    const botMember = await db
      .selectFrom('workspace_members')
      .select(['first_contributed_at', 'pending_uploads'])
      .where('user_id', '=', 'bot1')
      .executeTakeFirstOrThrow()
    expect(botMember.first_contributed_at).toBeNull()
    expect(botMember.pending_uploads).toBe(0)

    // A manually seeded bot contributor row is still excluded from the
    // denominator: a fourth human keeps hitting the guardrail.
    await db
      .updateTable('workspace_members')
      .set({ first_contributed_at: '2026-05-22T00:00:00.000Z' })
      .where('user_id', '=', 'bot1')
      .execute()
    await seedUser(db, 'u5')
    const human = await uploadShareable(
      db,
      { id: 'u5', emailVerified: true, workspaceId: 'ws-a', hd: 'example.com' },
      {
        file: htmlFile('human.html', '<p>blocked</p>'),
        visibility: 'private',
        grantEmails: [],
        containerId: null,
        stableKey: null,
        contributorGuardrailLimit: 3,
      },
    )
    expect(human).toEqual({ kind: 'contributor-limit-exceeded' })
  })

  test('a stopped bot is rejected before any R2 write', async () => {
    await db
      .insertInto('users')
      .values({
        id: 'bot1',
        email: 'bot-abc@bots.artifactshare.invalid',
        email_verified: 1,
        name: 'Bot',
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
        workspace_id: 'ws-a',
        kind: 'bot',
        bot_stopped_at: '2026-06-01T00:00:00.000Z',
      })
      .execute()
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: 'bot1',
        role: 'member',
        status: 'removed',
        removed_at: '2026-06-01T00:00:00.000Z',
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-06-01T00:00:00.000Z',
      })
      .execute()

    const result = await uploadShareable(
      db,
      {
        id: 'bot1',
        emailVerified: true,
        workspaceId: 'ws-a',
        hd: 'example.com',
      },
      {
        file: htmlFile('stopped-bot.html', '<p>rejected</p>'),
        visibility: 'private',
      },
    )
    expect(result).toEqual({ kind: 'workspace-access-revoked' })
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('allows the fourth free contributor with the production guardrail default', async () => {
    for (const id of ['u2', 'u3', 'u4']) {
      await seedUser(db, id)
      await seedContributor(db, id)
    }
    await seedUser(db, 'u5')

    const result = await uploadShareable(
      db,
      { id: 'u5', emailVerified: true, workspaceId: 'ws-a', hd: 'example.com' },
      {
        file: htmlFile('fourth-default.html', '<p>ok</p>'),
        visibility: 'private',
      },
    )

    expect(result.kind).toBe('ok')
  })

  test('allows the 101st non-free contributor with the production guardrail default', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', link_sharing_enabled: 1 })
      .where('id', '=', 'ws-a')
      .execute()
    for (let index = 1; index <= 100; index++) {
      const id = `u-filler-${index}`
      await seedUser(db, id)
      await seedContributor(db, id)
    }
    await seedUser(db, 'u-101')

    const result = await uploadShareable(
      db,
      {
        id: 'u-101',
        emailVerified: true,
        workspaceId: 'ws-a',
        hd: 'example.com',
      },
      {
        file: htmlFile('one-hundred-first-default.html', '<p>ok</p>'),
        visibility: 'private',
      },
    )

    expect(result.kind).toBe('ok')
  })

  test('rejects removed members as workspace-access-revoked instead of contributor-limit-exceeded', async () => {
    await seedUser(db, 'u-removed')
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: 'u-removed',
        role: 'member',
        status: 'removed',
        removed_at: '2026-06-26T00:00:00.000Z',
        created_at: '2026-06-26T00:00:00.000Z',
        updated_at: '2026-06-26T00:00:00.000Z',
      })
      .execute()

    const result = await uploadShareable(
      db,
      {
        id: 'u-removed',
        emailVerified: true,
        workspaceId: 'ws-a',
        hd: 'example.com',
      },
      {
        file: htmlFile('removed.html', '<p>blocked</p>'),
        visibility: 'private',
      },
    )

    expect(result).toEqual({ kind: 'workspace-access-revoked' })
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('returns workspace-access-revoked when removal races the contributor insert', async () => {
    await seedUser(db, 'u-raced')
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: 'u-raced',
        role: 'member',
        status: 'active',
        removed_at: null,
        removed_by: null,
        created_at: '2026-06-26T00:00:00.000Z',
        updated_at: '2026-06-26T00:00:00.000Z',
      })
      .execute()
    const executor = db.getExecutor()
    const executeQuery = executor.executeQuery.bind(executor)
    let raced = false
    vi.spyOn(executor, 'executeQuery').mockImplementation(async (query) => {
      if (
        !raced &&
        query.sql.toLowerCase().includes('insert into') &&
        query.sql.toLowerCase().includes('workspace_members')
      ) {
        raced = true
        sqliteRef.current
          ?.prepare(
            "UPDATE workspace_members SET status = 'removed', removed_at = '2026-06-27T00:00:00.000Z', updated_at = '2026-06-27T00:00:00.000Z' WHERE workspace_id = 'ws-a' AND user_id = 'u-raced'",
          )
          .run()
      }
      return executeQuery(query)
    })

    const result = await uploadShareable(
      db,
      {
        id: 'u-raced',
        emailVerified: true,
        workspaceId: 'ws-a',
        hd: 'example.com',
      },
      {
        file: htmlFile('raced-removal.html', '<p>blocked</p>'),
        visibility: 'private',
      },
    )

    expect(raced).toBe(true)
    expect(result).toEqual({ kind: 'workspace-access-revoked' })
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
    await expect(
      db
        .selectFrom('shareables')
        .select('id')
        .where('owner_user_id', '=', 'u-raced')
        .execute(),
    ).resolves.toEqual([])
  })

  test('cleans stale pending contributors before enforcing the contributor guardrail', async () => {
    for (const id of ['u2', 'u3']) {
      await seedUser(db, id)
      await seedContributor(db, id)
    }
    await seedUser(db, 'stale-pending')
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: 'stale-pending',
        role: 'member',
        status: 'active',
        first_contributed_at: null,
        last_contributed_at: null,
        pending_uploads: 1,
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()
    await seedUser(db, 'u5')

    const result = await uploadShareable(
      db,
      { id: 'u5', emailVerified: true, workspaceId: 'ws-a', hd: 'example.com' },
      {
        file: htmlFile('third.html', '<p>ok</p>'),
        visibility: 'private',
        grantEmails: [],
        containerId: null,
        stableKey: null,
        contributorGuardrailLimit: 3,
      },
    )

    expect(result.kind).toBe('ok')
    const stale = await db
      .selectFrom('workspace_members')
      .select(['user_id', 'pending_uploads', 'first_contributed_at'])
      .where('workspace_id', '=', 'ws-a')
      .where('user_id', '=', 'stale-pending')
      .executeTakeFirstOrThrow()
    expect(stale).toEqual({
      user_id: 'stale-pending',
      pending_uploads: 0,
      first_contributed_at: null,
    })
  })

  test('allows an existing contributor without increasing the contributor guardrail count', async () => {
    for (const id of ['owner-1', 'u2', 'u3']) {
      if (id !== 'owner-1') await seedUser(db, id)
      await seedContributor(db, id)
    }

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('again.html', '<p>again</p>'),
      visibility: 'private',
    })

    expect(result.kind).toBe('ok')
    const contributors = await db
      .selectFrom('workspace_members')
      .select(db.fn.count<number>('user_id').as('c'))
      .where('workspace_id', '=', 'ws-a')
      .executeTakeFirstOrThrow()
    expect(contributors.c).toBe(3)
  })

  test('uses an injected guardrail independently of the workspace plan', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'team' })
      .where('id', '=', 'ws-a')
      .execute()
    for (let i = 2; i <= 100; i++) {
      const id = `u${i}`
      await seedUser(db, id)
      await seedContributor(db, id)
    }
    await seedUser(db, 'u101')
    await seedUser(db, 'u102')

    const hundredth = await uploadShareable(
      db,
      {
        id: 'u101',
        emailVerified: true,
        workspaceId: 'ws-a',
        hd: 'example.com',
      },
      {
        file: htmlFile('hundredth.html', '<p>ok</p>'),
        visibility: 'private',
        grantEmails: [],
        containerId: null,
        stableKey: null,
        contributorGuardrailLimit: 100,
      },
    )
    const hundredFirst = await uploadShareable(
      db,
      {
        id: 'u102',
        emailVerified: true,
        workspaceId: 'ws-a',
        hd: 'example.com',
      },
      {
        file: htmlFile('hundred-first.html', '<p>blocked</p>'),
        visibility: 'private',
        grantEmails: [],
        containerId: null,
        stableKey: null,
        contributorGuardrailLimit: 100,
      },
    )

    expect(hundredth.kind).toBe('ok')
    expect(hundredFirst).toEqual({ kind: 'contributor-limit-exceeded' })
  })

  test('rejects URL-unsafe single-file names before reading the file body', async () => {
    const file = {
      name: 'report?v=2.html',
      type: 'text/html',
      size: 12,
      arrayBuffer: vi.fn(async () => {
        throw new Error('arrayBuffer should not be called')
      }),
    } as unknown as File

    const result = await uploadShareable(db, OWNER, {
      file: file,
      visibility: 'private',
    })

    expect(result).toEqual({ kind: 'invalid-path' })
    expect(file.arrayBuffer).not.toHaveBeenCalled()
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test.each(['', '.', '/', './.', '\\'])(
    'rejects the single-file name %j because it names no file',
    async (name) => {
      const result = await uploadShareable(db, OWNER, {
        file: htmlFile(name, '<p>hi</p>'),
        visibility: 'private',
      })

      expect(result).toEqual({ kind: 'invalid-path' })
      expect(storageMock.putArtifact).not.toHaveBeenCalled()
    },
  )

  test('normalizes single-file index entrypoint casing', async () => {
    nanoidMock.push(
      '0123456789abcdefghijklmnopqrstuvwxyz',
      'abc123def4',
      'v-index',
    )
    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('INDEX.html', '<!doctype html>'),
      visibility: 'private',
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') throw new Error('expected ok')
    expect(result.id).toBe('abc123def4')
    const version = await db
      .selectFrom('versions')
      .select(['id', 'entrypoint_path'])
      .where('shareable_id', '=', 'abc123def4')
      .executeTakeFirstOrThrow()
    expect(result.versionId).toBe(version.id)
    expect(version.entrypoint_path).toBe('/index.html')
    const shareable = await db
      .selectFrom('shareables')
      .select('container_id')
      .where('id', '=', 'abc123def4')
      .executeTakeFirstOrThrow()
    const container = await db
      .selectFrom('artifact_containers')
      .select(['kind', 'owner_user_id'])
      .where('id', '=', shareable.container_id)
      .executeTakeFirstOrThrow()
    expect(container).toEqual({
      kind: 'inbox',
      owner_user_id: OWNER.id,
    })
  })

  test('accepts upload at the exact-equality boundary (used + size === quota)', async () => {
    const body = 'x'.repeat(100)
    await db
      .updateTable('workspaces')
      .set({ storage_used_bytes: 104857600 - body.length })
      .where('id', '=', OWNER.workspaceId)
      .execute()

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('edge.html', body),
      visibility: 'private',
    })

    expect(result.kind).toBe('ok')
    const workspaceRow = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(workspaceRow.storage_used_bytes).toBe(104857600)
  })

  test('happy path puts to R2 and increments storage_used_bytes', async () => {
    const body = '<p>hello</p>'

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('hello.html', body),
      visibility: 'private',
    })

    expect(result.kind).toBe('ok')
    if (result.kind === 'ok') {
      expect(result.id).toMatch(/^[0-9a-z]{10}$/)
    }
    expect(storageMock.putArtifact).toHaveBeenCalledTimes(1)

    const versionRow = await db
      .selectFrom('versions')
      .select(['id', 'r2_key', 'size_bytes'])
      .executeTakeFirstOrThrow()
    expect(versionRow.size_bytes).toBe(body.length)
    expect(versionRow.r2_key).toMatch(/^artifacts\/.+\/.+\/index\.html$/)

    const events = await db.selectFrom('events').selectAll().execute()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: 'artifact_created',
      actor_user_id: OWNER.id,
      subject_id: versionRow.id,
    })

    const workspaceRow = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(workspaceRow.storage_used_bytes).toBe(body.length)
    const contributor = await db
      .selectFrom('workspace_members')
      .select([
        'first_contributed_at',
        'last_contributed_at',
        'pending_uploads',
      ])
      .where('workspace_id', '=', OWNER.workspaceId)
      .where('user_id', '=', OWNER.id)
      .executeTakeFirstOrThrow()
    expect(contributor.first_contributed_at).not.toBeNull()
    expect(contributor.last_contributed_at).toBe(
      contributor.first_contributed_at,
    )
    expect(contributor.pending_uploads).toBe(0)
  })

  test('applies link expiry policy for finite, unlimited, and default uploads', async () => {
    const finite = new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString()
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', link_sharing_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()

    const finiteResult = await uploadShareable(db, OWNER, {
      file: htmlFile('finite.html', '<p>finite</p>'),
      visibility: 'link',
      grantEmails: [],
      containerId: null,
      stableKey: null,
      linkExpiresAt: finite,
    })
    expect(finiteResult.kind).toBe('ok')
    if (finiteResult.kind !== 'ok') return
    expect(finiteResult.linkExpiresAt).toBe(finite)

    const defaultResult = await uploadShareable(db, OWNER, {
      file: htmlFile('default.html', '<p>default</p>'),
      visibility: 'link',
    })
    expect(defaultResult.kind).toBe('ok')
    if (defaultResult.kind !== 'ok') return
    expect(defaultResult.linkExpiresAt).not.toBeNull()

    await db
      .updateTable('workspaces')
      .set({ link_expiry_default_days: null, link_expiry_max_days: null })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const unlimitedResult = await uploadShareable(db, OWNER, {
      file: htmlFile('unlimited.html', '<p>unlimited</p>'),
      visibility: 'link',
      grantEmails: [],
      containerId: null,
      stableKey: null,
      linkExpiresAt: null,
    })
    expect(unlimitedResult.kind).toBe('ok')
    if (unlimitedResult.kind !== 'ok') return
    expect(unlimitedResult.linkExpiresAt).toBeNull()
  })

  test('returns distinct link write failures before storage work', async () => {
    const freeDisabled = await uploadShareable(db, OWNER, {
      file: htmlFile('free-link.html', '<p>free</p>'),
      visibility: 'link',
    })
    expect(freeDisabled).toEqual({ kind: 'link-sharing-disabled' })

    await db
      .updateTable('workspaces')
      .set({ plan: 'team', link_sharing_enabled: 0 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const disabled = await uploadShareable(db, OWNER, {
      file: htmlFile('disabled-link.html', '<p>disabled</p>'),
      visibility: 'link',
    })
    expect(disabled).toEqual({ kind: 'link-sharing-disabled' })

    const invalid = await uploadShareable(db, OWNER, {
      file: htmlFile('invalid-link.html', '<p>invalid</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
      stableKey: null,
      linkExpiresAt: '2026-01-01T00:00:00Z',
    })
    expect(invalid).toEqual({ kind: 'link-expiry-invalid' })
  })

  test('external posting bills the project workspace for storage, contributor, and ownership', async () => {
    searchSync.enabled = true
    const observed: Source[][] = []
    searchSync.sync.mockImplementation(async (workspaceId: string) => {
      observed.push(await inventory(db, workspaceId).execute())
    })
    await seedExternalProject(db)
    const body = '<p>external</p>'

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('ext.html', body),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return

    const shareable = await db
      .selectFrom('shareables')
      .select(['workspace_id', 'owner_user_id', 'container_id'])
      .where('id', '=', result.id)
      .executeTakeFirstOrThrow()
    expect(shareable.workspace_id).toBe(EXT_WS)
    expect(shareable.owner_user_id).toBe(OWNER.id)
    expect(shareable.container_id).toBe(EXT_PROJECT)
    await Promise.all(searchSync.tasks)
    expect(observed.flat()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: result.id,
          workspace_id: EXT_WS,
          current_version_id: result.versionId,
        }),
      ]),
    )

    // Storage and contributor land on the project workspace, never the poster's.
    const projectWs = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    expect(projectWs.storage_used_bytes).toBe(body.length)
    const posterWs = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(posterWs.storage_used_bytes).toBe(0)

    const projectContributor = await db
      .selectFrom('workspace_members')
      .select(['first_contributed_at', 'pending_uploads'])
      .where('workspace_id', '=', EXT_WS)
      .where('user_id', '=', OWNER.id)
      .executeTakeFirstOrThrow()
    expect(projectContributor.first_contributed_at).not.toBeNull()
    expect(projectContributor.pending_uploads).toBe(0)
    const posterContributor = await db
      .selectFrom('workspace_members')
      .select('user_id')
      .where('workspace_id', '=', OWNER.workspaceId)
      .where('user_id', '=', OWNER.id)
      .executeTakeFirst()
    expect(posterContributor).toBeUndefined()
  })

  test('external posting to plus workspace is rejected when over storage quota', async () => {
    await seedExternalProject(db, {
      plan: 'plus',
      storageUsedBytes: PLAN_STORAGE_QUOTA_BYTES.plus,
    })
    const body = '<p>over quota</p>'

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('ext.html', body),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
    })

    expect(result).toEqual({ kind: 'quota-exceeded' })
    const projectWs = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    expect(projectWs.storage_used_bytes).toBe(PLAN_STORAGE_QUOTA_BYTES.plus)
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('external posting to contracted team workspace succeeds over storage quota and still accounts', async () => {
    await seedExternalProject(db, {
      plan: 'team',
      stripeSubscriptionStatus: 'active',
      storageQuotaBytes: 100,
      storageUsedBytes: 100,
    })
    const body = '<p>over quota</p>'

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('ext.html', body),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
    })

    expect(result.kind).toBe('ok')
    const projectWs = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    expect(projectWs.storage_used_bytes).toBe(100 + body.length)
  })

  test('external posting blocks new contributors at the upload guardrail while existing contributors continue', async () => {
    await seedExternalProject(db)
    for (let i = 0; i < 3; i++) {
      await seedExternalContributorFiller(db, `ext-c-${i}`)
    }

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('ext.html', '<p>x</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
      contributorGuardrailLimit: 3,
    })

    expect(result).toEqual({ kind: 'contributor-limit-exceeded' })
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: EXT_WS,
        user_id: OWNER.id,
        role: 'member',
        status: 'active',
        first_contributed_at: '2026-05-22T00:00:00.000Z',
        last_contributed_at: '2026-05-22T00:00:00.000Z',
        pending_uploads: 0,
        removed_at: null,
        removed_by: null,
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()
    const existing = await uploadShareable(db, OWNER, {
      file: htmlFile('existing.html', '<p>existing</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
      contributorGuardrailLimit: 3,
    })
    expect(existing.kind).toBe('ok')
  })

  test('cross-workspace posting is rejected when the workspace policy is disabled', async () => {
    await seedExternalProject(db, {
      plan: 'team',
      externalPostingEnabled: false,
    })

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('ext.html', '<p>x</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
    })

    expect(result).toEqual({ kind: 'invalid-container' })
    const projectWs = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    expect(projectWs.storage_used_bytes).toBe(0)
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('cross-workspace posting is rejected for a viewer-only relationship', async () => {
    await seedExternalProject(db, { role: 'viewer' })

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('ext.html', '<p>x</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
    })

    expect(result).toEqual({ kind: 'invalid-container' })
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('external posting batch failure releases the project workspace slot and quota', async () => {
    await seedExternalProject(db)
    sqliteRef.failNextBatch = true

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('ext.html', '<p>x</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
    })

    expect(result).toEqual({ kind: 'storage-failed' })
    expect(storageMock.deleteArtifact).toHaveBeenCalledTimes(1)
    const projectWs = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    expect(projectWs.storage_used_bytes).toBe(0)
    const projectContributor = await db
      .selectFrom('workspace_members')
      .select(['user_id', 'pending_uploads', 'first_contributed_at'])
      .where('workspace_id', '=', EXT_WS)
      .where('user_id', '=', OWNER.id)
      .executeTakeFirstOrThrow()
    expect(projectContributor).toEqual({
      user_id: OWNER.id,
      pending_uploads: 0,
      first_contributed_at: null,
    })
  })

  test('saves initial grants in the same create batch', async () => {
    const result = await uploadShareable(
      db,
      { ...OWNER, email: 'Owner@Example.com' },
      {
        file: htmlFile('hello.html', '<p>hello</p>'),
        visibility: 'private',
        grantEmails: [
          'A@example.com',
          ' a@example.com ',
          'OWNER@example.com',
          'b@example.com',
        ],
      },
    )

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    const grants = await db
      .selectFrom('shareable_grants')
      .select(['shareable_id', 'granted_email', 'granted_by'])
      .where('shareable_id', '=', result.id)
      .orderBy('granted_email', 'asc')
      .execute()

    expect(grants).toEqual([
      {
        shareable_id: result.id,
        granted_email: 'a@example.com',
        granted_by: OWNER.id,
      },
      {
        shareable_id: result.id,
        granted_email: 'b@example.com',
        granted_by: OWNER.id,
      },
    ])
  })

  test('stores only the manual grant emails for an inbox upload', async () => {
    await seedProjectShareDefault(db, 'pg-1', 'Project@example.com')
    await seedProjectShareDefault(db, 'pg-2', 'owner@example.com')

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('hello.html', '<p>hello</p>'),
      visibility: 'private',
      grantEmails: ['Manual@example.com', 'project@example.com'],
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return

    const grants = await db
      .selectFrom('shareable_grants')
      .select(['granted_email', 'granted_by'])
      .where('shareable_id', '=', result.id)
      .orderBy('granted_email', 'asc')
      .execute()

    expect(grants).toEqual([
      { granted_email: 'manual@example.com', granted_by: OWNER.id },
      { granted_email: 'project@example.com', granted_by: OWNER.id },
    ])
  })

  test('stores a single file shareable in an explicit project container', async () => {
    await seedProjectContainer(db)

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('hello.html', '<p>hello</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: 'project-a',
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return

    const shareable = await db
      .selectFrom('shareables')
      .select('container_id')
      .where('id', '=', result.id)
      .executeTakeFirstOrThrow()

    expect(shareable).toEqual({ container_id: 'project-a' })
  })

  test('a project upload inherits the audience live without copying defaults into grants', async () => {
    await seedProjectShareDefault(db, 'pg-1', 'Project@example.com')

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('hello.html', '<p>hello</p>'),
      visibility: 'project',
      grantEmails: ['Manual@example.com'],
      containerId: 'project-a',
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return

    const shareable = await db
      .selectFrom('shareables')
      .select(['visibility', 'container_id'])
      .where('id', '=', result.id)
      .executeTakeFirstOrThrow()
    const grants = await db
      .selectFrom('shareable_grants')
      .select('granted_email')
      .where('shareable_id', '=', result.id)
      .orderBy('granted_email', 'asc')
      .execute()

    // visibility='project' で関係者を参照するだけ。コピーしないので grants は
    // 明示した個別共有だけになる。
    expect(shareable).toEqual({
      visibility: 'project',
      container_id: 'project-a',
    })
    expect(grants.map((grant) => grant.granted_email)).toEqual([
      'manual@example.com',
    ])
  })

  test('a private project upload does not inherit the audience', async () => {
    await seedProjectShareDefault(db, 'pg-1', 'project@example.com')

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('hello.html', '<p>hello</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: 'project-a',
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return

    const shareable = await db
      .selectFrom('shareables')
      .select('visibility')
      .where('id', '=', result.id)
      .executeTakeFirstOrThrow()
    const grants = await db
      .selectFrom('shareable_grants')
      .select('granted_email')
      .where('shareable_id', '=', result.id)
      .execute()

    expect(shareable).toEqual({ visibility: 'private' })
    expect(grants).toEqual([])
  })

  test('coerces project visibility to private when the container is not a project', async () => {
    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('hello.html', '<p>hello</p>'),
      visibility: 'project',
      grantEmails: [],
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return

    const shareable = await db
      .selectFrom('shareables')
      .select('visibility')
      .where('id', '=', result.id)
      .executeTakeFirstOrThrow()

    expect(shareable).toEqual({ visibility: 'private' })
  })

  test('rejects a single file upload when the requested container is not a project', async () => {
    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('hello.html', '<p>hello</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: 'missing-project',
    })

    expect(result).toEqual({ kind: 'invalid-container' })
    const count = await db
      .selectFrom('shareables')
      .select((eb) => eb.fn.countAll().as('count'))
      .executeTakeFirstOrThrow()
    expect(Number(count.count)).toBe(0)
  })

  test('rejects a single file upload when the requested container is an inbox', async () => {
    await db
      .insertInto('artifact_containers')
      .values({
        id: 'owner-inbox',
        workspace_id: 'ws-a',
        kind: 'inbox',
        owner_user_id: OWNER.id,
        created_by_id: OWNER.id,
        name: '未整理',
        description: null,
        archived_at: null,
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('hello.html', '<p>hello</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: 'owner-inbox',
    })

    expect(result).toEqual({ kind: 'invalid-container' })
  })

  test('rejects a single file upload when the requested project belongs to another workspace', async () => {
    await db
      .insertInto('workspaces')
      .values({
        id: 'ws-b',
        hd: 'other.example.com',
        name: 'Other',
        created_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()
    await db
      .insertInto('artifact_containers')
      .values({
        id: 'project-other-workspace',
        workspace_id: 'ws-b',
        kind: 'project',
        owner_user_id: null,
        created_by_id: null,
        name: 'Other Project',
        description: null,
        archived_at: null,
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('hello.html', '<p>hello</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: 'project-other-workspace',
    })

    expect(result).toEqual({ kind: 'invalid-container' })
  })

  test('accepts exactly 50 normalized initial grants', async () => {
    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('hello.html', '<p>hello</p>'),
      visibility: 'private',
      grantEmails: numberedEmails(50),
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    const grantsCount = await db
      .selectFrom('shareable_grants')
      .select(db.fn.count<number>('granted_email').as('c'))
      .where('shareable_id', '=', result.id)
      .executeTakeFirstOrThrow()
    expect(grantsCount.c).toBe(50)
  })

  test('rejects more than 50 normalized initial grants before storage write', async () => {
    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('hello.html', '<p>hello</p>'),
      visibility: 'private',
      grantEmails: numberedEmails(51),
    })

    expect(result).toEqual({ kind: 'too-many-grants', limit: 50 })
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('does not count project share defaults toward unspecified upload grants', async () => {
    for (let index = 0; index < 50; index++) {
      await seedProjectShareDefault(
        db,
        `pg-${index}`,
        `project-${index}@example.com`,
      )
    }

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('hello.html', '<p>hello</p>'),
      visibility: 'private',
      grantEmails: ['manual@example.com'],
    })

    expect(result.kind).toBe('ok')
  })

  test('D1 batch failure triggers R2 compensation (deleteArtifact)', async () => {
    sqliteRef.failNextBatch = true

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('hello.html', '<p>hello</p>'),
      visibility: 'private',
    })

    expect(result).toEqual({ kind: 'storage-failed' })
    expect(storageMock.putArtifact).toHaveBeenCalledTimes(1)
    expect(storageMock.deleteArtifact).toHaveBeenCalledTimes(1)
    // The compensation should reference the same R2 key that was put.
    expect(storageMock.deleteArtifact.mock.calls[0]?.[0]).toBe(
      storageMock.putArtifact.mock.calls[0]?.[0],
    )

    const versionsCount = await db
      .selectFrom('versions')
      .select(db.fn.count<number>('id').as('c'))
      .executeTakeFirstOrThrow()
    expect(versionsCount.c).toBe(0)
    const contributor = await db
      .selectFrom('workspace_members')
      .select(['user_id', 'pending_uploads', 'first_contributed_at'])
      .where('workspace_id', '=', OWNER.workspaceId)
      .where('user_id', '=', OWNER.id)
      .executeTakeFirstOrThrow()
    expect(contributor).toEqual({
      user_id: OWNER.id,
      pending_uploads: 0,
      first_contributed_at: null,
    })
  })

  test('D1 batch failure with initial grants leaves no shareable or grants', async () => {
    sqliteRef.failNextBatch = true

    const result = await uploadShareable(
      db,
      { ...OWNER, email: 'owner@example.com' },
      {
        file: htmlFile('hello.html', '<p>hello</p>'),
        visibility: 'private',
        grantEmails: ['viewer@example.com'],
      },
    )

    expect(result).toEqual({ kind: 'storage-failed' })
    expect(storageMock.putArtifact).toHaveBeenCalledTimes(1)
    expect(storageMock.deleteArtifact).toHaveBeenCalledTimes(1)

    const shareablesCount = await db
      .selectFrom('shareables')
      .select(db.fn.count<number>('id').as('c'))
      .executeTakeFirstOrThrow()
    const grantsCount = await db
      .selectFrom('shareable_grants')
      .select(db.fn.count<number>('shareable_id').as('c'))
      .executeTakeFirstOrThrow()
    const workspaceRow = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    const contributor = await db
      .selectFrom('workspace_members')
      .select(['user_id', 'pending_uploads', 'first_contributed_at'])
      .where('workspace_id', '=', OWNER.workspaceId)
      .where('user_id', '=', OWNER.id)
      .executeTakeFirstOrThrow()
    expect(shareablesCount.c).toBe(0)
    expect(grantsCount.c).toBe(0)
    expect(workspaceRow.storage_used_bytes).toBe(0)
    expect(contributor).toEqual({
      user_id: OWNER.id,
      pending_uploads: 0,
      first_contributed_at: null,
    })
  })

  test('retries the whole upload when shareable id collides at D1 insert time', async () => {
    nanoidMock.push(ID_ALPHABET, 'raceid0001', 'nextid0001')
    sqliteRef.beforeNextBatch = async () => {
      await seedShareableWithVersions(db, {
        shareableId: 'raceid0001',
        versions: [],
      })
    }

    const body = '<p>race</p>'
    const result = await withMutedConsoleWarn(() =>
      uploadShareable(db, OWNER, {
        file: htmlFile('race.html', body),
        visibility: 'private',
      }),
    )

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') throw new Error('expected ok')
    expect(result.id).toBe('nextid0001')
    expect(storageMock.putArtifact).toHaveBeenCalledTimes(2)
    expect(storageMock.deleteArtifact).toHaveBeenCalledTimes(1)
    expect(storageMock.deleteArtifact.mock.calls[0]?.[1]).toBe(
      storageMock.putArtifact.mock.calls[0]?.[1],
    )

    const uploaded = await db
      .selectFrom('shareables')
      .select(['id', 'current_version_id'])
      .where('id', '=', 'nextid0001')
      .executeTakeFirstOrThrow()
    expect(uploaded.current_version_id).toBe(result.versionId)

    const workspaceRow = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(workspaceRow.storage_used_bytes).toBe(body.length)
  })

  test('retries and compensates when an active publication claims the generated id before insert', async () => {
    nanoidMock.push(ID_ALPHABET, 'raceid0001', 'nextid0001')
    sqliteRef.beforeNextBatch = async () => {
      await db
        .insertInto('link_publications')
        .values({
          workspace_id: OWNER.workspaceId,
          shareable_id: 'raceid0001',
          latest_published_at: new Date().toISOString(),
        })
        .execute()
    }

    const body = '<p>publication id race</p>'
    const result = await withMutedConsoleWarn(() =>
      uploadShareable(db, OWNER, {
        file: htmlFile('publication-race.html', body),
        visibility: 'private',
      }),
    )

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') throw new Error('expected ok')
    expect(result.id).toBe('nextid0001')
    expect(storageMock.putArtifact).toHaveBeenCalledTimes(2)
    expect(storageMock.deleteArtifact).toHaveBeenCalledTimes(1)
    expect(storageMock.deleteArtifact.mock.calls[0]?.[1]).toBe(
      storageMock.putArtifact.mock.calls[0]?.[1],
    )
    await expect(
      db
        .selectFrom('shareables')
        .select('id')
        .where('id', '=', 'raceid0001')
        .executeTakeFirst(),
    ).resolves.toBeUndefined()
    await expect(
      db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .where('id', '=', OWNER.workspaceId)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ storage_used_bytes: body.length })
  })

  test('cleans up upload reservations when a concurrent publication fills the quota at insert time', async () => {
    const now = new Date()
    await db
      .updateTable('workspaces')
      .set({ created_at: now.toISOString(), link_sharing_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    await db
      .insertInto('link_publications')
      .values(
        Array.from({ length: 19 }, (_, index) => ({
          workspace_id: OWNER.workspaceId,
          shareable_id: `counted-${index}`,
          latest_published_at: new Date(
            now.getTime() - index * 1000,
          ).toISOString(),
        })),
      )
      .execute()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .insertInto('link_publications')
        .values({
          workspace_id: OWNER.workspaceId,
          shareable_id: 'concurrent-publication',
          latest_published_at: now.toISOString(),
        })
        .execute()
    }

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('quota-race.html', '<p>quota race</p>'),
      visibility: 'link',
    })

    expect(result).toMatchObject({
      kind: 'link-publish-rate-limited',
      limit: 20,
    })
    expect(storageMock.putArtifact).toHaveBeenCalledTimes(1)
    expect(storageMock.deleteArtifact).toHaveBeenCalledTimes(1)
    await expect(
      db.selectFrom('shareables').select('id').execute(),
    ).resolves.toEqual([])
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
    await expect(
      db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .where('id', '=', OWNER.workspaceId)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ storage_used_bytes: 0 })
    await expect(
      db
        .selectFrom('workspace_members')
        .select('pending_uploads')
        .where('workspace_id', '=', OWNER.workspaceId)
        .where('user_id', '=', OWNER.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ pending_uploads: 0 })
  })

  test('keeps non-constraint D1 errors as storage-failed even if the id now exists', async () => {
    nanoidMock.push(ID_ALPHABET, 'raceid0001')
    sqliteRef.beforeNextBatch = async () => {
      await seedShareableWithVersions(db, {
        shareableId: 'raceid0001',
        versions: [],
      })
      sqliteRef.failNextBatch = true
    }

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('non-constraint.html', '<p>fail</p>'),
      visibility: 'private',
    })

    expect(result).toEqual({ kind: 'storage-failed' })
    expect(storageMock.putArtifact).toHaveBeenCalledTimes(1)
    expect(storageMock.deleteArtifact).toHaveBeenCalledTimes(1)

    const workspaceRow = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(workspaceRow.storage_used_bytes).toBe(0)
  })

  test('returns id-exhausted when D1 insert-time id collisions exhaust retry attempts', async () => {
    const collidingIds = [
      'raceid0001',
      'raceid0002',
      'raceid0003',
      'raceid0004',
      'raceid0005',
    ]
    nanoidMock.push(ID_ALPHABET, ...collidingIds)
    const collideNextId = async () => {
      const shareableId = collidingIds.shift()
      if (!shareableId) return
      await seedShareableWithVersions(db, { shareableId, versions: [] })
      if (collidingIds.length > 0) sqliteRef.beforeNextBatch = collideNextId
    }
    sqliteRef.beforeNextBatch = collideNextId

    const result = await withMutedConsoleWarn(() =>
      uploadShareable(db, OWNER, {
        file: htmlFile('exhaust-late.html', '<p>race</p>'),
        visibility: 'private',
      }),
    )

    expect(result).toEqual({ kind: 'id-exhausted' })
    expect(storageMock.putArtifact).toHaveBeenCalledTimes(5)
    expect(storageMock.deleteArtifact).toHaveBeenCalledTimes(5)

    const workspaceRow = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(workspaceRow.storage_used_bytes).toBe(0)
  })
})

describe('commitDialogChanges', () => {
  test('records durable publication history without advancing link-to-link saves or erasing hides', async () => {
    await db
      .updateTable('workspaces')
      .set({ link_sharing_enabled: 1 })
      .where('id', '=', 'ws-a')
      .execute()
    const first = await commitDialogChanges(db, OWNER, 'share1', {
      visibility: 'link',
    })
    expect(first.kind).toBe('ok')
    const publication = await db
      .selectFrom('link_publications')
      .selectAll()
      .where('shareable_id', '=', 'share1')
      .executeTakeFirstOrThrow()

    const linkSave = await commitDialogChanges(db, OWNER, 'share1', {
      linkExpiresAt: new Date(Date.now() + 60 * 60 * 1000).toISOString(),
    })
    expect(linkSave.kind).toBe('ok')
    await expect(
      db
        .selectFrom('link_publications')
        .select('latest_published_at')
        .where('shareable_id', '=', 'share1')
        .executeTakeFirst(),
    ).resolves.toEqual({
      latest_published_at: publication.latest_published_at,
    })

    expect(
      (
        await commitDialogChanges(db, OWNER, 'share1', {
          visibility: 'private',
        })
      ).kind,
    ).toBe('ok')
    // test-wait: elapsed-time — the second change needs a later timestamp than the first.
    await new Promise((resolve) => setTimeout(resolve, 2))
    expect(
      (
        await commitDialogChanges(db, OWNER, 'share1', {
          visibility: 'link',
        })
      ).kind,
    ).toBe('ok')
    const republished = await db
      .selectFrom('link_publications')
      .select('latest_published_at')
      .where('shareable_id', '=', 'share1')
      .executeTakeFirstOrThrow()
    expect(
      republished.latest_published_at > publication.latest_published_at,
    ).toBe(true)
    expect((await deleteShareable(db, OWNER, 'share1')).kind).toBe('ok')
    await expect(
      db
        .selectFrom('link_publications')
        .select('shareable_id')
        .where('shareable_id', '=', 'share1')
        .executeTakeFirst(),
    ).resolves.toEqual({ shareable_id: 'share1' })
  })

  test('maps a trigger-time publication refusal after an early check passed', async () => {
    const now = new Date()
    await db
      .updateTable('workspaces')
      .set({ created_at: now.toISOString(), link_sharing_enabled: 1 })
      .where('id', '=', 'ws-a')
      .execute()
    await db
      .insertInto('link_publications')
      .values(
        Array.from({ length: 19 }, (_, index) => ({
          workspace_id: 'ws-a',
          shareable_id: `counted-${index}`,
          latest_published_at: new Date(
            now.getTime() - index * 1000,
          ).toISOString(),
        })),
      )
      .execute()
    sqliteRef.beforeNextBatch = async () => {
      sqliteRef.current
        ?.prepare(
          `
          INSERT INTO link_publications (
            workspace_id, shareable_id, latest_published_at
          ) VALUES ('ws-a', 'concurrent-publication', ?)
        `,
        )
        .run(now.toISOString())
    }

    const result = await commitDialogChanges(db, OWNER, 'share1', {
      visibility: 'link',
    })

    expect(result).toMatchObject({
      kind: 'link-publish-rate-limited',
      limit: 20,
    })
    await expect(
      db
        .selectFrom('shareables')
        .select('visibility')
        .where('id', '=', 'share1')
        .executeTakeFirst(),
    ).resolves.toEqual({ visibility: 'private' })
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('rolls back requested grants when the link visibility mutation matches no row', async () => {
    await db
      .updateTable('workspaces')
      .set({ link_sharing_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    sqliteRef.beforeNextBatch = async () => {
      await db.deleteFrom('shareables').where('id', '=', 'share1').execute()
    }

    const result = await commitDialogChanges(db, OWNER, 'share1', {
      visibility: 'link',
      addEmails: ['viewer@example.com'],
    })

    expect(result).toEqual({ kind: 'commit-failed' })
    await expect(
      db.selectFrom('shareable_grants').selectAll().execute(),
    ).resolves.toEqual([])
    await expect(
      db.selectFrom('link_publications').selectAll().execute(),
    ).resolves.toEqual([])
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
  })
  let db: Kysely<DB>
  let batchCount: { current: number }

  beforeEach(async () => {
    batchCount = { current: 0 }
    const fixture = createD1BatchFixture({ sqlite: sqliteRef, batchCount })
    db = fixture.db
    sqliteRef.current = fixture.sqlite
    sqliteRef.failNextBatch = false
    sqliteRef.beforeNextBatch = null
    await seed(db)
    await seedShareableWithVersions(db, {
      shareableId: 'share1',
      versions: [
        {
          id: 'v1',
          r2Key: 'artifacts/share1/v1/index.html',
          sizeBytes: 12,
        },
      ],
    })
  })

  afterEach(async () => {
    await db.destroy()
    sqliteRef.current = null
    sqliteRef.beforeNextBatch = null
  })

  test('does not save the owner email as a grant', async () => {
    const result = await commitDialogChanges(
      db,
      { ...OWNER, email: 'Owner@Example.com' },
      'share1',
      {
        addEmails: [' viewer@example.com ', 'OWNER@example.com'],
      },
    )

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.grants.map((grant) => grant.email)).toEqual([
      'viewer@example.com',
    ])

    const grants = await db
      .selectFrom('shareable_grants')
      .select('granted_email')
      .where('shareable_id', '=', 'share1')
      .orderBy('granted_email', 'asc')
      .execute()
    expect(grants.map((grant) => grant.granted_email)).toEqual([
      'viewer@example.com',
    ])
  })

  test('switches an artifact to project visibility from the dialog', async () => {
    await seedProjectShareDefault(db, 'pg-1', 'viewer@example.com')
    await db
      .updateTable('shareables')
      .set({ container_id: 'project-a' })
      .where('id', '=', 'share1')
      .execute()

    const result = await commitDialogChanges(db, OWNER, 'share1', {
      visibility: 'project',
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.visibility).toBe('project')
    const event = await db
      .selectFrom('events')
      .select(['actor_user_id', 'payload'])
      .where('shareable_id', '=', 'share1')
      .where('type', '=', 'visibility_changed')
      .executeTakeFirstOrThrow()
    expect(event.actor_user_id).toBe(OWNER.id)
    expect(JSON.parse(event.payload!)).toEqual({
      from: 'private',
      to: 'project',
    })
  })

  test('records the actual visibility when the dialog pre-read is stale', async () => {
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('shareables')
        .set({ visibility: 'link' })
        .where('id', '=', 'share1')
        .execute()
    }

    const result = await commitDialogChanges(db, OWNER, 'share1', {
      visibility: 'workspace',
    })

    expect(result.kind).toBe('ok')
    const row = await db
      .selectFrom('shareables')
      .select('visibility')
      .where('id', '=', 'share1')
      .executeTakeFirstOrThrow()
    expect(row.visibility).toBe('workspace')
    const event = await db
      .selectFrom('events')
      .select('payload')
      .where('shareable_id', '=', 'share1')
      .where('type', '=', 'visibility_changed')
      .executeTakeFirstOrThrow()
    expect(JSON.parse(event.payload!)).toEqual({
      from: 'link',
      to: 'workspace',
    })
  })

  test('coerces project visibility to private when the artifact is not in a project', async () => {
    const result = await commitDialogChanges(db, OWNER, 'share1', {
      visibility: 'project',
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.visibility).toBe('private')
  })

  test('preserves omitted expiry on an existing link and clears it for non-link visibility', async () => {
    const currentExpiry = '2026-08-01T00:00:00.000Z'
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', link_sharing_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    await db
      .updateTable('shareables')
      .set({ visibility: 'link', link_expires_at: currentExpiry })
      .where('id', '=', 'share1')
      .execute()

    const preserved = await commitDialogChanges(db, OWNER, 'share1', {})
    expect(preserved.kind).toBe('ok')
    if (preserved.kind !== 'ok') return
    expect(preserved.linkExpiresAt).toBe(currentExpiry)
    await expect(
      db
        .selectFrom('events')
        .select('id')
        .where('shareable_id', '=', 'share1')
        .where('type', '=', 'visibility_changed')
        .execute(),
    ).resolves.toHaveLength(0)

    const cleared = await commitDialogChanges(db, OWNER, 'share1', {
      visibility: 'private',
    })
    expect(cleared.kind).toBe('ok')
    const row = await db
      .selectFrom('shareables')
      .select(['visibility', 'link_expires_at'])
      .where('id', '=', 'share1')
      .executeTakeFirstOrThrow()
    expect(row).toEqual({ visibility: 'private', link_expires_at: null })
    const event = await db
      .selectFrom('events')
      .select(['actor_user_id', 'payload'])
      .where('shareable_id', '=', 'share1')
      .where('type', '=', 'visibility_changed')
      .executeTakeFirstOrThrow()
    expect(event.actor_user_id).toBe(OWNER.id)
    expect(JSON.parse(event.payload!)).toEqual({
      from: 'link',
      to: 'private',
    })
  })

  test('uses the workspace default when changing a non-link artifact to link', async () => {
    await db
      .updateTable('workspaces')
      .set({
        plan: 'plus',
        link_sharing_enabled: 1,
        link_expiry_default_days: 30,
      })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const result = await commitDialogChanges(db, OWNER, 'share1', {
      visibility: 'link',
    })
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.linkExpiresAt).not.toBeNull()
  })

  test('removes existing owner grants when saving dialog changes', async () => {
    await db
      .insertInto('shareable_grants')
      .values([
        {
          shareable_id: 'share1',
          granted_email: 'Owner@Example.com',
          granted_at: '2026-05-22T00:00:00.000Z',
          granted_by: OWNER.id,
        },
        {
          shareable_id: 'share1',
          granted_email: 'viewer@example.com',
          granted_at: '2026-05-22T00:00:00.000Z',
          granted_by: OWNER.id,
        },
      ])
      .execute()

    const result = await commitDialogChanges(
      db,
      { ...OWNER, email: 'owner@example.com' },
      'share1',
      { visibility: 'workspace' },
    )

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.grants.map((grant) => grant.email)).toEqual([
      'viewer@example.com',
    ])

    const ownerGrant = await db
      .selectFrom('shareable_grants')
      .select('granted_email')
      .where('shareable_id', '=', 'share1')
      .where('granted_email', '=', 'Owner@Example.com')
      .executeTakeFirst()
    expect(ownerGrant).toBeUndefined()
  })

  test('listGrants hides existing owner grants', async () => {
    await db
      .insertInto('shareable_grants')
      .values([
        {
          shareable_id: 'share1',
          granted_email: 'Owner@Example.com',
          granted_at: '2026-05-22T00:00:00.000Z',
          granted_by: OWNER.id,
        },
        {
          shareable_id: 'share1',
          granted_email: 'viewer@example.com',
          granted_at: '2026-05-22T00:00:00.000Z',
          granted_by: OWNER.id,
        },
      ])
      .execute()

    const result = await listGrants(
      db,
      { ...OWNER, email: 'OWNER@example.com' },
      'share1',
    )

    expect(result).toMatchObject({
      kind: 'ok',
      grants: [{ email: 'viewer@example.com' }],
    })
  })

  test('listGrants resolves the user profile for a mixed-case stored grant', async () => {
    await seedUser(db, 'viewer')
    await db
      .insertInto('shareable_grants')
      .values({
        shareable_id: 'share1',
        granted_email: 'Viewer@Example.com',
        granted_at: '2026-05-22T00:00:00.000Z',
        granted_by: OWNER.id,
      })
      .execute()

    const result = await listGrants(
      db,
      { ...OWNER, email: 'owner@example.com' },
      'share1',
    )

    expect(result).toMatchObject({
      kind: 'ok',
      grants: [
        {
          email: 'Viewer@Example.com',
          user: { id: 'viewer', name: 'viewer', image: null, kind: 'human' },
        },
      ],
    })
  })

  test('lookupGrantUsers excludes the owner email', async () => {
    await seedUser(db, 'viewer')

    const result = await lookupGrantUsers(
      db,
      { ...OWNER, email: 'OWNER@example.com' },
      'share1',
      ['viewer@example.com', 'owner@example.com'],
    )

    expect(result).toEqual({
      kind: 'ok',
      entries: [
        {
          email: 'viewer@example.com',
          user: { id: 'viewer', name: 'viewer', image: null, kind: 'human' },
        },
      ],
    })
  })

  test('allows dialog grants up to exactly 50 entries', async () => {
    await insertGrants(db, 'share1', numberedEmails(49))

    const result = await commitDialogChanges(
      db,
      { ...OWNER, email: 'owner@example.com' },
      'share1',
      {
        addEmails: ['person-50@example.com'],
      },
    )

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.grants).toHaveLength(50)
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('keeps existing requested grants idempotent and deletes publication context last', async () => {
    let statements: Array<{ sql: string; params: unknown[] }> = []
    sqliteRef.beforeNextBatch = async (nextStatements) => {
      statements = nextStatements
    }

    const first = await commitDialogChanges(db, OWNER, 'share1', {
      addEmails: ['viewer@example.com'],
    })
    const second = await commitDialogChanges(db, OWNER, 'share1', {
      addEmails: ['VIEWER@example.com'],
    })

    expect(first.kind).toBe('ok')
    expect(second.kind).toBe('ok')
    expect(batchCount.current).toBe(2)
    expect(statements[0]?.sql).toContain(
      'insert into "link_publication_attempts"',
    )
    expect(statements[0]?.params.slice(0, 2)).toEqual(['ws-a', 'share1'])
    const publishedAt = statements[0]?.params[2]
    const windowStart = statements[0]?.params[3]
    expect(typeof publishedAt).toBe('string')
    expect(typeof windowStart).toBe('string')
    expect(
      Date.parse(publishedAt as string) - Date.parse(windowStart as string),
    ).toBe(24 * 60 * 60 * 1000)
    expect(statements[0]?.params.slice(-3)).toEqual([20, 0, 1])
    expect(statements.at(-1)?.sql).toContain(
      'delete from "link_publication_attempts"',
    )
    await expect(
      db
        .selectFrom('shareable_grants')
        .select('granted_email')
        .where('shareable_id', '=', 'share1')
        .execute(),
    ).resolves.toEqual([{ granted_email: 'viewer@example.com' }])
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('keeps a mixed-case stored grant idempotent across normalized repeated additions', async () => {
    await db
      .insertInto('shareable_grants')
      .values({
        shareable_id: 'share1',
        granted_email: 'Viewer@Example.com',
        granted_at: '2026-05-22T00:00:00.000Z',
        granted_by: OWNER.id,
      })
      .execute()

    const result = await commitDialogChanges(db, OWNER, 'share1', {
      addEmails: [
        'viewer@example.com',
        'VIEWER@EXAMPLE.COM',
        ' viewer@example.com ',
      ],
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.grants.map((grant) => grant.email)).toEqual([
      'Viewer@Example.com',
    ])
    const stored = await db
      .selectFrom('shareable_grants')
      .select('granted_email')
      .where('shareable_id', '=', 'share1')
      .execute()
    expect(stored).toHaveLength(1)
    expect(
      new Set(stored.map((grant) => grant.granted_email.toLowerCase())),
    ).toEqual(new Set(['viewer@example.com']))
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('rejects dialog additions beyond 50 entries', async () => {
    await insertGrants(db, 'share1', numberedEmails(50))

    const result = await commitDialogChanges(
      db,
      { ...OWNER, email: 'owner@example.com' },
      'share1',
      {
        addEmails: ['person-51@example.com'],
      },
    )

    expect(result).toEqual({ kind: 'too-many-grants', limit: 50 })
  })

  test('rolls back a private-to-link save if a concurrent grant reaches the limit first', async () => {
    await insertGrants(db, 'share1', numberedEmails(49))
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', link_sharing_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .insertInto('shareable_grants')
        .values({
          shareable_id: 'share1',
          granted_email: 'person-50@example.com',
          granted_at: '2026-05-22T00:00:00.000Z',
          granted_by: OWNER.id,
        })
        .execute()
    }

    const result = await commitDialogChanges(
      db,
      { ...OWNER, email: 'owner@example.com' },
      'share1',
      {
        addEmails: ['person-51@example.com'],
        visibility: 'link',
      },
    )

    expect(result).toEqual({ kind: 'too-many-grants', limit: 50 })
    const grants = await db
      .selectFrom('shareable_grants')
      .select('granted_email')
      .where('shareable_id', '=', 'share1')
      .orderBy('granted_email', 'asc')
      .execute()
    expect(grants.map((grant) => grant.granted_email)).toHaveLength(50)
    expect(grants.map((grant) => grant.granted_email)).not.toContain(
      'person-51@example.com',
    )
    await expect(
      db
        .selectFrom('shareables')
        .select(['visibility', 'link_expires_at'])
        .where('id', '=', 'share1')
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ visibility: 'private', link_expires_at: null })
    await expect(
      db
        .selectFrom('events')
        .select('id')
        .where('shareable_id', '=', 'share1')
        .where('type', '=', 'visibility_changed')
        .execute(),
    ).resolves.toHaveLength(0)
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
    expect(batchCount.current).toBe(1)
  })

  test('rolls back a link-to-private save if a concurrent grant reaches the limit first', async () => {
    const originalExpiry = '2026-10-01T00:00:00.000Z'
    await db
      .updateTable('shareables')
      .set({ visibility: 'link', link_expires_at: originalExpiry })
      .where('id', '=', 'share1')
      .execute()
    await insertGrants(db, 'share1', numberedEmails(49))
    sqliteRef.beforeNextBatch = async () => {
      await db
        .insertInto('shareable_grants')
        .values({
          shareable_id: 'share1',
          granted_email: 'person-50@example.com',
          granted_at: '2026-05-22T00:00:00.000Z',
          granted_by: OWNER.id,
        })
        .execute()
    }

    const result = await commitDialogChanges(db, OWNER, 'share1', {
      addEmails: ['person-51@example.com'],
      visibility: 'private',
    })

    expect(result).toEqual({ kind: 'too-many-grants', limit: 50 })
    await expect(
      db
        .selectFrom('shareables')
        .select(['visibility', 'link_expires_at'])
        .where('id', '=', 'share1')
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ visibility: 'link', link_expires_at: originalExpiry })
    await expect(
      db
        .selectFrom('events')
        .select('id')
        .where('shareable_id', '=', 'share1')
        .where('type', '=', 'visibility_changed')
        .execute(),
    ).resolves.toEqual([])
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
    expect(batchCount.current).toBe(1)
  })

  test('rolls back grant-only removals and additions when the in-batch assertion fails', async () => {
    await insertGrants(db, 'share1', numberedEmails(49))
    sqliteRef.beforeNextBatch = async () => {
      await db
        .insertInto('shareable_grants')
        .values({
          shareable_id: 'share1',
          granted_email: 'person-50@example.com',
          granted_at: '2026-05-22T00:00:00.000Z',
          granted_by: OWNER.id,
        })
        .execute()
    }

    const result = await commitDialogChanges(db, OWNER, 'share1', {
      removeEmails: ['person-1@example.com'],
      addEmails: ['person-51@example.com', 'person-52@example.com'],
    })

    expect(result).toEqual({ kind: 'too-many-grants', limit: 50 })
    const grants = await db
      .selectFrom('shareable_grants')
      .select('granted_email')
      .where('shareable_id', '=', 'share1')
      .execute()
    expect(grants).toHaveLength(50)
    expect(grants.map((grant) => grant.granted_email)).toContain(
      'person-1@example.com',
    )
    expect(grants.map((grant) => grant.granted_email)).not.toContain(
      'person-51@example.com',
    )
    expect(grants.map((grant) => grant.granted_email)).not.toContain(
      'person-52@example.com',
    )
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
    expect(batchCount.current).toBe(1)
  })

  test('allows replacing a grant when existing data is already over the limit', async () => {
    await insertGrants(db, 'share1', numberedEmails(51))

    const result = await commitDialogChanges(
      db,
      { ...OWNER, email: 'owner@example.com' },
      'share1',
      {
        addEmails: ['replacement@example.com'],
        removeEmails: ['person-51@example.com'],
      },
    )

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.grants).toHaveLength(51)
    expect(result.grants.map((grant) => grant.email)).toContain(
      'replacement@example.com',
    )
    expect(result.grants.map((grant) => grant.email)).not.toContain(
      'person-51@example.com',
    )
  })

  test('allows existing over-limit grants to be removed without dropping access', async () => {
    await insertGrants(db, 'share1', numberedEmails(51))

    const result = await commitDialogChanges(
      db,
      { ...OWNER, email: 'owner@example.com' },
      'share1',
      {
        removeEmails: ['person-51@example.com'],
      },
    )

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.grants).toHaveLength(50)
  })
})

describe('StaticSiteBundleUploadSession', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    const fixture = createD1BatchFixture({ sqlite: sqliteRef })
    db = fixture.db
    sqliteRef.current = fixture.sqlite
    sqliteRef.failNextBatch = false
    sqliteRef.beforeNextBatch = null
    nanoidMock.reset()
    storageMock.putArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifacts.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifactsByPrefix.mockReset().mockResolvedValue(undefined)
    await seed(db)
  })

  afterEach(async () => {
    await db.destroy()
    sqliteRef.current = null
    sqliteRef.beforeNextBatch = null
  })

  test.each([true, false])(
    'bot multipart site create respects its fixed project: %s',
    async (allowed) => {
      await seedProjectContainer(db)
      const bot = {
        ...OWNER,
        id: 'site-bot',
        email: 'bot-site@bots.artifactshare.invalid',
      }
      await db
        .insertInto('users')
        .values({
          id: bot.id,
          email: bot.email,
          email_verified: 1,
          kind: 'bot',
          workspace_id: bot.workspaceId,
          created_at: '2026-01-01',
          updated_at: '2026-01-01',
        })
        .execute()
      await db
        .insertInto('workspace_members')
        .values({
          workspace_id: bot.workspaceId,
          user_id: bot.id,
          role: 'member',
          status: 'active',
          created_at: '2026-01-01',
          updated_at: '2026-01-01',
        })
        .execute()
      await db
        .insertInto('agent_profiles')
        .values({
          id: 'bot-profile',
          user_id: bot.id,
          workspace_id: OWNER.workspaceId,
          created_at: '2026-01-01',
        })
        .execute()
      const authority: CliAuthority = {
        kind: 'agent',
        familyId: 'bot-family',
        workspaceId: OWNER.workspaceId,
        projectId: allowed ? 'project-a' : 'other-project',
        projectNameSnapshot: 'Project',
        agentProfileId: 'bot-profile',
      }
      sqliteRef.current!
        .exec(`INSERT INTO cli_family_authorities (family_id,user_id,preset,workspace_id,project_id,project_name_snapshot,agent_profile_id,status,created_at,updated_at) VALUES ('bot-family','${bot.id}','agent','ws-a','project-a','Project','bot-profile','active','2026-01-01','2026-01-01');
INSERT INTO cli_refresh_credentials (id,user_id,token_hash,family_id,expires_at,created_at) VALUES ('bot-family','${bot.id}','bot-family-hash','bot-family','2099-01-01','2026-01-01');
INSERT INTO bot_destination_projects (family_id,project_id,project_name_snapshot,created_at) SELECT 'bot-family','project-a','Project','2026-01-01' WHERE ${allowed ? 1 : 0};`)
      const form = new FormData()
      form.set('visibility', 'project')
      form.set('container_id', 'project-a')
      form.set(
        'file',
        new File(['<p>bot</p>'], 'index.html', { type: 'text/html' }),
      )
      const content = staticSiteRequestContent(
        new Request('https://example.com/api/shareables/uploads', {
          method: 'POST',
          body: form,
        }),
        { expectedContainerId: 'project-a' },
      )
      const result = await content.session.publish({
        db,
        user: { ...bot, emailVerified: true, msTenantId: null },
        authority,
        target: { kind: 'create' },
        containerId: 'project-a',
        idempotencyKey: null,
        touchArtifactKeyId: null,
      })
      expect(result.kind).toBe(allowed ? 'ok' : 'invalid-container')
      expect(
        await db.selectFrom('shareables').select('id').execute(),
      ).toHaveLength(allowed ? 1 : 0)
    },
  )

  test('names the file and the 10 MB limit when one multipart file is too large', async () => {
    const form = new FormData()
    form.append('file', siteFile('/index.html', 16, 'text/html'))
    form.append('file', siteFile('/assets/hero.png', 10 * MB + 1, 'image/png'))
    const request = new Request(
      'https://example.com/api/shareables/uploads?artifact_kind=static_site',
      { method: 'POST', body: form },
    )

    const result = await staticSiteRequestContent(request, {
      expectedContainerId: null,
    }).session.publish({
      db,
      user: { ...OWNER, msTenantId: null },
      authority: null,
      target: { kind: 'create' },
      containerId: null,
      idempotencyKey: null,
      touchArtifactKeyId: null,
    })
    const response = staticSitePublishResponse(request, result)

    expect(response.status).toBe(413)
    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'file-too-large',
        message: 'File is larger than 10 MB: /assets/hero.png',
      },
    })
    expect(await db.selectFrom('shareables').selectAll().execute()).toEqual([])
  })

  test('records a link-visible static-site creation in the durable ledger', async () => {
    await db
      .updateTable('workspaces')
      .set({ link_sharing_enabled: 1 })
      .where('id', '=', 'ws-a')
      .execute()
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)
    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') return
    await begun.session.addFile(siteFile('/index.html', 16, 'text/html'))

    const result = await begun.session.commit('link')

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    await expect(
      db
        .selectFrom('link_publications')
        .select('shareable_id')
        .where('shareable_id', '=', result.id)
        .executeTakeFirst(),
    ).resolves.toEqual({ shareable_id: result.id })
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('stores each file as it is accepted, then commits manifest rows', async () => {
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })
    await expect(
      begun.session.addFile(siteFile('/style.css', 8, 'text/css')),
    ).resolves.toEqual({ kind: 'ok' })
    await expect(
      begun.session.addFile(siteFile('/favicon.ico', 4, 'image/x-icon')),
    ).resolves.toEqual({ kind: 'ok' })
    await expect(
      begun.session.addFile(siteFile('/assets/app.js.map', 12, '')),
    ).resolves.toEqual({ kind: 'ok' })
    expect(storageMock.putArtifact).toHaveBeenCalledTimes(4)

    const result = await begun.session.commit('private')

    expect(result).toEqual({
      kind: 'ok',
      id: begun.session.shareableId,
      versionId: begun.session.versionId,
      linkExpiresAt: null,
      visibility: 'private',
    })
    const shareable = await db
      .selectFrom('shareables')
      .select([
        'artifact_kind',
        'visibility',
        'current_version_id',
        'name',
        'derived_title',
        'container_id',
      ])
      .where('id', '=', begun.session.shareableId)
      .executeTakeFirstOrThrow()
    expect(shareable.artifact_kind).toBe('static_site')
    expect(shareable.visibility).toBe('private')

    const events = await db.selectFrom('events').selectAll().execute()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: 'artifact_created',
      shareable_id: begun.session.shareableId,
      subject_id: begun.session.versionId,
    })
    expect(shareable.current_version_id).toBe(begun.session.versionId)
    expect(shareable.name).toBe('index.html')
    expect(shareable.derived_title).toBeNull()
    const container = await db
      .selectFrom('artifact_containers')
      .select(['kind', 'owner_user_id'])
      .where('id', '=', shareable.container_id)
      .executeTakeFirstOrThrow()
    expect(container).toEqual({
      kind: 'inbox',
      owner_user_id: OWNER.id,
    })
    const versionFiles = await db
      .selectFrom('version_files')
      .select(['path', 'size_bytes'])
      .where('version_id', '=', begun.session.versionId)
      .orderBy('path', 'asc')
      .execute()
    expect(versionFiles).toEqual([
      { path: '/assets/app.js.map', size_bytes: 12 },
      { path: '/favicon.ico', size_bytes: 4 },
      { path: '/index.html', size_bytes: 16 },
      { path: '/style.css', size_bytes: 8 },
    ])
    const version = await db
      .selectFrom('versions')
      .select('fallback_to_index')
      .where('id', '=', begun.session.versionId)
      .executeTakeFirstOrThrow()
    expect(version.fallback_to_index).toBe(1)
    const contributor = await db
      .selectFrom('workspace_members')
      .select(['user_id', 'pending_uploads'])
      .where('workspace_id', '=', OWNER.workspaceId)
      .where('user_id', '=', OWNER.id)
      .executeTakeFirstOrThrow()
    expect(contributor).toEqual({ user_id: OWNER.id, pending_uploads: 0 })
  })

  test('applies link expiry policy when committing a static site', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', link_sharing_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)
    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await begun.session.addFile(siteFile('/index.html', 16, 'text/html'))

    const result = await begun.session.commit(
      'link',
      [],
      new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString(),
    )
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.linkExpiresAt).not.toBeNull()
    const row = await db
      .selectFrom('shareables')
      .select(['visibility', 'link_expires_at'])
      .where('id', '=', begun.session.shareableId)
      .executeTakeFirstOrThrow()
    expect(row.visibility).toBe('link')
    expect(row.link_expires_at).toBe(result.linkExpiresAt)
  })

  test('commits initial grants with static site rows', async () => {
    const begun = await beginStaticSiteBundleUploadSession(db, {
      ...OWNER,
      email: 'owner@example.com',
    })

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })

    const result = await begun.session.commit('workspace', [
      'viewer@example.com',
      'OWNER@example.com',
    ])

    expect(result).toEqual({
      kind: 'ok',
      id: begun.session.shareableId,
      versionId: begun.session.versionId,
      linkExpiresAt: null,
      visibility: 'workspace',
    })
    const grants = await db
      .selectFrom('shareable_grants')
      .select(['shareable_id', 'granted_email', 'granted_by'])
      .where('shareable_id', '=', begun.session.shareableId)
      .execute()
    expect(grants).toEqual([
      {
        shareable_id: begun.session.shareableId,
        granted_email: 'viewer@example.com',
        granted_by: OWNER.id,
      },
    ])
  })

  test('stores only the manual grant emails for an inbox static site upload', async () => {
    await seedProjectShareDefault(
      db,
      'pg-static-1',
      'project-static@example.com',
    )
    const begun = await beginStaticSiteBundleUploadSession(db, {
      ...OWNER,
      email: 'owner@example.com',
    })

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })

    const result = await begun.session.commit('private', [
      'manual-static@example.com',
    ])

    expect(result).toEqual({
      kind: 'ok',
      id: begun.session.shareableId,
      versionId: begun.session.versionId,
      linkExpiresAt: null,
      visibility: 'private',
    })
    const grants = await db
      .selectFrom('shareable_grants')
      .select('granted_email')
      .where('shareable_id', '=', begun.session.shareableId)
      .orderBy('granted_email', 'asc')
      .execute()
    expect(grants.map((grant) => grant.granted_email)).toEqual([
      'manual-static@example.com',
    ])
  })

  test('stores a static site shareable in an explicit project container', async () => {
    await seedProjectContainer(db)
    const begun = await beginStaticSiteBundleUploadSession(
      db,
      {
        ...OWNER,
        email: 'owner@example.com',
      },
      'project-a',
    )

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })

    const result = await begun.session.commit('private')

    expect(result).toEqual({
      kind: 'ok',
      id: begun.session.shareableId,
      versionId: begun.session.versionId,
      linkExpiresAt: null,
      visibility: 'private',
    })
    const shareable = await db
      .selectFrom('shareables')
      .select('container_id')
      .where('id', '=', begun.session.shareableId)
      .executeTakeFirstOrThrow()
    expect(shareable).toEqual({ container_id: 'project-a' })
  })

  test('a static site project upload inherits the audience live without copying defaults', async () => {
    await seedProjectShareDefault(db, 'pg-static-include', 'static@example.com')
    const begun = await beginStaticSiteBundleUploadSession(
      db,
      {
        ...OWNER,
        email: 'owner@example.com',
      },
      'project-a',
    )

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })

    const result = await begun.session.commit('project', [
      'manual-static@example.com',
    ])

    expect(result).toEqual({
      kind: 'ok',
      id: begun.session.shareableId,
      versionId: begun.session.versionId,
      linkExpiresAt: null,
      visibility: 'project',
    })
    const shareable = await db
      .selectFrom('shareables')
      .select(['visibility', 'container_id'])
      .where('id', '=', begun.session.shareableId)
      .executeTakeFirstOrThrow()
    const grants = await db
      .selectFrom('shareable_grants')
      .select('granted_email')
      .where('shareable_id', '=', begun.session.shareableId)
      .orderBy('granted_email', 'asc')
      .execute()

    expect(shareable).toEqual({
      visibility: 'project',
      container_id: 'project-a',
    })
    expect(grants.map((grant) => grant.granted_email)).toEqual([
      'manual-static@example.com',
    ])
  })

  test('rejects static site initial grants beyond 50 and removes uploaded files', async () => {
    const begun = await beginStaticSiteBundleUploadSession(db, {
      ...OWNER,
      email: 'owner@example.com',
    })

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })

    const result = await begun.session.commit('private', numberedEmails(51))

    expect(result).toEqual({ kind: 'too-many-grants', limit: 50 })
    expect(storageMock.deleteArtifactsByPrefix).toHaveBeenCalledWith(
      {},
      `ws-a/${begun.session.shareableId}/${begun.session.versionId}/`,
    )
    const grantsCount = await db
      .selectFrom('shareable_grants')
      .select(db.fn.count<number>('granted_email').as('c'))
      .executeTakeFirstOrThrow()
    expect(grantsCount.c).toBe(0)
  })

  test('rejects a static site commit when the contributor guardrail is reached', async () => {
    for (const id of ['u2', 'u3', 'u4']) {
      await seedUser(db, id)
      await seedContributor(db, id)
    }
    await seedUser(db, 'u5')

    const begun = await beginStaticSiteBundleUploadSession(
      db,
      {
        id: 'u5',
        emailVerified: true,
        workspaceId: 'ws-a',
      },
      null,
      null,
      { contributorGuardrailLimit: 3 },
    )

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })

    const result = await begun.session.commit('private')

    expect(result).toEqual({ kind: 'contributor-limit-exceeded' })
    expect(storageMock.deleteArtifactsByPrefix).toHaveBeenCalledWith(
      {},
      `ws-a/${begun.session.shareableId}/${begun.session.versionId}/`,
    )
    const contributor = await db
      .selectFrom('workspace_members')
      .select('user_id')
      .where('workspace_id', '=', 'ws-a')
      .where('user_id', '=', 'u5')
      .executeTakeFirst()
    expect(contributor).toBeUndefined()
  })

  test('normalizes root entrypoint casing before storing R2 keys', async () => {
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/INDEX.HTML', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })

    const result = await begun.session.commit('private')

    expect(result).toEqual({
      kind: 'ok',
      id: begun.session.shareableId,
      versionId: begun.session.versionId,
      linkExpiresAt: null,
      visibility: 'private',
    })
    expect(storageMock.putArtifact).toHaveBeenCalledWith(
      {},
      `ws-a/${begun.session.shareableId}/${begun.session.versionId}/index.html`,
      expect.any(ArrayBuffer),
      { contentType: 'text/html; charset=utf-8' },
    )
    const version = await db
      .selectFrom('versions')
      .select('entrypoint_path')
      .where('id', '=', begun.session.versionId)
      .executeTakeFirstOrThrow()
    expect(version.entrypoint_path).toBe('/index.html')
  })

  test('normalizes Unicode paths to NFC before duplicate checks and R2 keys', async () => {
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)
    const nfcPath = '/assets/café.html'
    const nfdPath = '/assets/cafe\u0301.html'

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })
    await expect(
      begun.session.addFile(siteFile(nfdPath, 12, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })

    const duplicate = await begun.session.addFile(
      fakeSiteFile(nfcPath, 12, 'text/html'),
    )

    expect(duplicate).toEqual({ kind: 'duplicate-path', path: nfcPath })
    expect(storageMock.putArtifact).toHaveBeenCalledWith(
      {},
      `ws-a/${begun.session.shareableId}/${begun.session.versionId}/assets/café.html`,
      expect.any(ArrayBuffer),
      { contentType: 'text/html; charset=utf-8' },
    )
    expect(
      storageMock.putArtifact.mock.calls.map((call) => call[1]),
    ).not.toContain(
      `ws-a/${begun.session.shareableId}/${begun.session.versionId}/assets/cafe\u0301.html`,
    )

    const result = await begun.session.commit('private')

    expect(result).toEqual({
      kind: 'ok',
      id: begun.session.shareableId,
      versionId: begun.session.versionId,
      linkExpiresAt: null,
      visibility: 'private',
    })
    const versionFiles = await db
      .selectFrom('version_files')
      .select('path')
      .where('version_id', '=', begun.session.versionId)
      .where('path', 'like', '/assets/%')
      .execute()
    expect(versionFiles).toEqual([{ path: nfcPath }])
  })

  test('ignores OS metadata files in static site bundles', async () => {
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })
    await expect(
      begun.session.addFile(siteFile('/.DS_Store', 12, '')),
    ).resolves.toEqual({ kind: 'ok' })
    await expect(
      begun.session.addFile(siteFile('/assets/Thumbs.db', 12, '')),
    ).resolves.toEqual({ kind: 'ok' })
    await expect(
      begun.session.addFile(
        siteFile('/__MACOSX/next-export/index.html', 12, 'text/html'),
      ),
    ).resolves.toEqual({ kind: 'ok' })

    expect(begun.session.fileCount).toBe(1)
    expect(storageMock.putArtifact).toHaveBeenCalledTimes(1)
  })

  test('ignores trailing OS metadata after reaching the static site file limit', async () => {
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')

    for (let index = 0; index < 50; index += 1) {
      await expect(
        begun.session.addFile(
          siteFile(`/pages/${index}.html`, 16, 'text/html'),
        ),
      ).resolves.toEqual({ kind: 'ok' })
    }

    await expect(
      begun.session.addFile(siteFile('/.DS_Store', 12, '')),
    ).resolves.toEqual({ kind: 'ok' })
    await expect(
      begun.session.addFile(
        siteFile('/__MACOSX/pages/extra.html', 12, 'text/html'),
      ),
    ).resolves.toEqual({ kind: 'ok' })

    expect(begun.session.fileCount).toBe(50)
    expect(storageMock.putArtifact).toHaveBeenCalledTimes(50)
  })

  test('uses an HTML entrypoint title as the static site display title', async () => {
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(
        siteTextFile(
          '/index.html',
          '<!doctype html><title>Agency Report</title><h1>Body</h1>',
          'text/html',
        ),
      ),
    ).resolves.toEqual({ kind: 'ok' })
    await expect(
      begun.session.addFile(siteFile('/style.css', 8, 'text/css')),
    ).resolves.toEqual({ kind: 'ok' })

    const result = await begun.session.commit('private')

    expect(result).toEqual({
      kind: 'ok',
      id: begun.session.shareableId,
      versionId: begun.session.versionId,
      linkExpiresAt: null,
      visibility: 'private',
    })
    const shareable = await db
      .selectFrom('shareables')
      .select(['name', 'derived_title'])
      .where('id', '=', begun.session.shareableId)
      .executeTakeFirstOrThrow()
    expect(shareable).toEqual({
      name: 'Agency Report',
      derived_title: 'Agency Report',
    })
  })

  test('uses a Markdown entrypoint heading as the static site display title', async () => {
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(
        siteTextFile('/index.md', '# Release Notes\n\nSee [details](./a.md).'),
      ),
    ).resolves.toEqual({ kind: 'ok' })

    const result = await begun.session.commit('private')

    expect(result).toEqual({
      kind: 'ok',
      id: begun.session.shareableId,
      versionId: begun.session.versionId,
      linkExpiresAt: null,
      visibility: 'private',
    })
    const shareable = await db
      .selectFrom('shareables')
      .select(['name', 'derived_title'])
      .where('id', '=', begun.session.shareableId)
      .executeTakeFirstOrThrow()
    expect(shareable).toEqual({
      name: 'Release Notes',
      derived_title: 'Release Notes',
    })
    const version = await db
      .selectFrom('versions')
      .select('fallback_to_index')
      .where('id', '=', begun.session.versionId)
      .executeTakeFirstOrThrow()
    expect(version.fallback_to_index).toBe(0)
  })

  test.each(['', 'text/html'])(
    'stores WASM and Parquet in create and update sessions with client MIME %j',
    async (type) => {
      const created = await beginStaticSiteBundleUploadSession(db, OWNER)
      if (created.kind !== 'ok') throw new Error('expected create session')
      const assets = [
        {
          path: '/engine.WASM',
          bytes: new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0]),
          mime: 'application/wasm',
        },
        {
          path: '/data/rows.PARQUET',
          bytes: new Uint8Array([80, 65, 82, 49, 0, 255, 128, 80, 65, 82, 49]),
          mime: 'application/octet-stream',
        },
      ]
      const storeFiles = async (session: StaticSiteBundleUploadSession) => {
        expect(
          await session.addFile(
            siteTextFile('/index.html', '<p>Dashboard</p>', 'text/html'),
          ),
        ).toEqual({ kind: 'ok' })
        for (const asset of assets) {
          expect(
            await session.addFile(
              new File([asset.bytes], asset.path, { type }),
            ),
          ).toEqual({ kind: 'ok' })
          expect(storageMock.putArtifact).toHaveBeenCalledWith(
            {},
            expect.stringContaining(asset.path),
            asset.bytes.buffer,
            { contentType: asset.mime },
          )
        }
        expect(
          await session.addFile(
            new File(['no'], '/unsupported.bin', { type: 'application/wasm' }),
          ),
        ).toEqual({ kind: 'unsupported-type', path: '/unsupported.bin' })
      }
      const checkRows = async (versionId: string) => {
        const rows = await db
          .selectFrom('version_files')
          .select(['path', 'mime_type', 'size_bytes'])
          .where('version_id', '=', versionId)
          .execute()
        for (const asset of assets)
          expect(rows).toContainEqual({
            path: asset.path,
            mime_type: asset.mime,
            size_bytes: asset.bytes.length,
          })
      }
      await storeFiles(created.session)
      expect((await created.session.commit('private')).kind).toBe('ok')
      await checkRows(created.session.versionId)
      const updated = await beginStaticSiteBundleVersionUploadSession(
        db,
        OWNER,
        created.session.shareableId,
      )
      if (updated.kind !== 'ok') throw new Error('expected update session')
      storageMock.putArtifact.mockClear()
      await storeFiles(updated.session)
      expect((await updated.session.commitVersion()).kind).toBe('ok')
      await checkRows(updated.session.versionId)
    },
  )

  test('a static site session refuses use after it was committed or aborted', async () => {
    const committed = await beginStaticSiteBundleUploadSession(db, OWNER)
    if (committed.kind !== 'ok') throw new Error('expected ok')
    await committed.session.addFile(siteFile('/index.html', 16, 'text/html'))
    expect((await committed.session.commit('private')).kind).toBe('ok')
    await expect(
      committed.session.addFile(siteFile('/late.html', 8, 'text/html')),
    ).rejects.toThrow('static_site_upload_session_closed')
    await expect(committed.session.commit('private')).rejects.toThrow(
      'static_site_upload_session_closed',
    )

    const aborted = await beginStaticSiteBundleUploadSession(db, OWNER)
    if (aborted.kind !== 'ok') throw new Error('expected ok')
    await aborted.session.abort()
    await expect(aborted.session.commit('private')).rejects.toThrow(
      'static_site_upload_session_closed',
    )
  })

  test('accepts framework sidecars and MP4 video in static site bundles', async () => {
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })
    await expect(
      begun.session.addFile(siteFile('/blog.data', 12, '')),
    ).resolves.toEqual({ kind: 'ok' })
    await expect(
      begun.session.addFile(siteFile('/about.rsc', 12, '')),
    ).resolves.toEqual({ kind: 'ok' })
    await expect(
      begun.session.addFile(siteFile('/about.meta', 12, '')),
    ).resolves.toEqual({ kind: 'ok' })
    await expect(
      begun.session.addFile(siteFile('/demo.mp4', 12, 'video/mp4')),
    ).resolves.toEqual({ kind: 'ok' })

    const result = await begun.session.commit('private')

    expect(result).toEqual({
      kind: 'ok',
      id: begun.session.shareableId,
      versionId: begun.session.versionId,
      linkExpiresAt: null,
      visibility: 'private',
    })
    const dataFile = await db
      .selectFrom('version_files')
      .select(['path', 'mime_type'])
      .where('version_id', '=', begun.session.versionId)
      .where('path', '=', '/blog.data')
      .executeTakeFirstOrThrow()
    expect(dataFile).toEqual({
      path: '/blog.data',
      mime_type: 'application/octet-stream',
    })
    const sidecarFiles = await db
      .selectFrom('version_files')
      .select(['path', 'mime_type'])
      .where('version_id', '=', begun.session.versionId)
      .where('path', 'in', ['/about.rsc', '/about.meta'])
      .orderBy('path')
      .execute()
    expect(sidecarFiles).toEqual([
      {
        path: '/about.meta',
        mime_type: 'text/plain; charset=utf-8',
      },
      {
        path: '/about.rsc',
        mime_type: 'text/x-component; charset=utf-8',
      },
    ])
    const videoFile = await db
      .selectFrom('version_files')
      .select(['path', 'mime_type'])
      .where('version_id', '=', begun.session.versionId)
      .where('path', '=', '/demo.mp4')
      .executeTakeFirstOrThrow()
    expect(videoFile).toEqual({
      path: '/demo.mp4',
      mime_type: 'video/mp4',
    })
  })

  test.each([
    {
      name: 'react-spa',
      requiredPaths: ['/index.html'],
      requiredPathPrefixes: ['/assets/'],
    },
    {
      name: 'react-router-prerender',
      requiredPaths: ['/blog.data', '/blog/index.html', '/index.html'],
      requiredPathPrefixes: ['/assets/'],
    },
    {
      name: 'next-export',
      requiredPaths: ['/404.html', '/about.html', '/index.html'],
      requiredPathPrefixes: ['/_next/static/', '/about/'],
    },
  ])(
    'commits the $name sample fixture as a static site bundle',
    async (sample) => {
      const begun = await beginStaticSiteBundleUploadSession(db, OWNER)
      const fixture = await loadStaticSiteFixture(sample.name)

      expect(begun.kind).toBe('ok')
      if (begun.kind !== 'ok') throw new Error('expected ok')
      for (const file of await loadStaticSiteFixtureFiles(sample.name)) {
        await expect(begun.session.addFile(file)).resolves.toEqual({
          kind: 'ok',
        })
      }
      if (sample.name === 'next-export') {
        sqliteRef.beforeNextBatch = async (stmts) => {
          const versionFileInserts = stmts.filter((stmt) =>
            stmt.sql.includes('insert into "version_files"'),
          )
          expect(versionFileInserts.length).toBeGreaterThan(1)
          for (const stmt of versionFileInserts) {
            expect(stmt.params.length).toBeLessThanOrEqual(72)
          }
        }
      }

      const result = await begun.session.commit('private')

      expect(result).toEqual({
        kind: 'ok',
        id: begun.session.shareableId,
        versionId: begun.session.versionId,
        linkExpiresAt: null,
        visibility: 'private',
      })
      const version = await db
        .selectFrom('versions')
        .select(['entrypoint_path', 'fallback_to_index'])
        .where('id', '=', begun.session.versionId)
        .executeTakeFirstOrThrow()
      expect(version).toEqual({
        entrypoint_path: '/index.html',
        fallback_to_index: 1,
      })
      const paths = await db
        .selectFrom('version_files')
        .select('path')
        .where('version_id', '=', begun.session.versionId)
        .orderBy('path', 'asc')
        .execute()
      const storedPaths = paths.map((file) => file.path)
      expect(storedPaths).toHaveLength(fixture.length)
      expect(storedPaths).toEqual(expect.arrayContaining(sample.requiredPaths))
      for (const prefix of sample.requiredPathPrefixes) {
        expect(storedPaths.some((path) => path.startsWith(prefix))).toBe(true)
      }
    },
  )

  test('rejects control characters in bundle paths before reading or writing file content', async () => {
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    const file = fakeSiteFile('/assets/app\n.js', 11, 'text/javascript')
    const result = await begun.session.addFile(file)

    expect(result).toMatchObject({
      kind: 'invalid-path',
      path: '/assets/app\n.js',
    })
    expect(file.arrayBuffer).not.toHaveBeenCalled()
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
    await begun.session.abort()
  })

  test('rejects over-quota sessions before reading or writing file content', async () => {
    await db
      .updateTable('workspaces')
      .set({ storage_used_bytes: 104857600 - 10 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    const file = fakeSiteFile('/index.html', 11, 'text/html')
    const result = await begun.session.addFile(file)

    expect(result).toEqual({ kind: 'quota-exceeded' })
    expect(file.arrayBuffer).not.toHaveBeenCalled()
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
    await begun.session.abort()
    const placeholder = await db
      .selectFrom('shareables')
      .select('id')
      .where('id', '=', begun.session.shareableId)
      .executeTakeFirst()
    expect(placeholder).toBeUndefined()
  })

  test('cleans up uploaded files when commit validation fails', async () => {
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/about.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })

    const result = await begun.session.commit('private')

    expect(result).toEqual({ kind: 'missing-entrypoint' })
    expect(storageMock.deleteArtifactsByPrefix).toHaveBeenCalledWith(
      {},
      `ws-a/${begun.session.shareableId}/${begun.session.versionId}/`,
    )
    const shareable = await db
      .selectFrom('shareables')
      .select('id')
      .where('id', '=', begun.session.shareableId)
      .executeTakeFirst()
    expect(shareable).toBeUndefined()
  })

  test('maps a late shareable id collision to id-exhausted after cleanup', async () => {
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)
    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })
    sqliteRef.beforeNextBatch = async () => {
      await seedShareableWithVersions(db, {
        shareableId: begun.session.shareableId,
        versions: [],
      })
    }

    const result = await begun.session.commit('private')

    expect(result).toEqual({ kind: 'id-exhausted' })
    expect(storageMock.deleteArtifactsByPrefix).toHaveBeenCalledWith(
      {},
      `ws-a/${begun.session.shareableId}/${begun.session.versionId}/`,
    )
    await expect(
      db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .where('id', '=', OWNER.workspaceId)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ storage_used_bytes: 0 })
    await expect(
      db
        .selectFrom('workspace_members')
        .select('pending_uploads')
        .where('workspace_id', '=', OWNER.workspaceId)
        .where('user_id', '=', OWNER.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ pending_uploads: 0 })
  })

  test('maps an active publication id collision to id-exhausted after cleanup', async () => {
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)
    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })
    sqliteRef.beforeNextBatch = async () => {
      await db
        .insertInto('link_publications')
        .values({
          workspace_id: OWNER.workspaceId,
          shareable_id: begun.session.shareableId,
          latest_published_at: new Date().toISOString(),
        })
        .execute()
    }

    const result = await begun.session.commit('private')

    expect(result).toEqual({ kind: 'id-exhausted' })
    expect(storageMock.deleteArtifactsByPrefix).toHaveBeenCalledWith(
      {},
      `ws-a/${begun.session.shareableId}/${begun.session.versionId}/`,
    )
    await expect(
      db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .where('id', '=', OWNER.workspaceId)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ storage_used_bytes: 0 })
    await expect(
      db
        .selectFrom('workspace_members')
        .select('pending_uploads')
        .where('workspace_id', '=', OWNER.workspaceId)
        .where('user_id', '=', OWNER.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ pending_uploads: 0 })
  })

  test('cleans up a static upload when a concurrent publication fills the quota at commit', async () => {
    const now = new Date()
    await db
      .updateTable('workspaces')
      .set({ created_at: now.toISOString(), link_sharing_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    await db
      .insertInto('link_publications')
      .values(
        Array.from({ length: 19 }, (_, index) => ({
          workspace_id: OWNER.workspaceId,
          shareable_id: `counted-${index}`,
          latest_published_at: new Date(
            now.getTime() - index * 1000,
          ).toISOString(),
        })),
      )
      .execute()
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)
    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })
    sqliteRef.beforeNextBatch = async () => {
      await db
        .insertInto('link_publications')
        .values({
          workspace_id: OWNER.workspaceId,
          shareable_id: 'concurrent-publication',
          latest_published_at: now.toISOString(),
        })
        .execute()
    }

    const result = await begun.session.commit('link')

    expect(result).toMatchObject({
      kind: 'link-publish-rate-limited',
      limit: 20,
    })
    expect(storageMock.deleteArtifactsByPrefix).toHaveBeenCalledWith(
      {},
      `ws-a/${begun.session.shareableId}/${begun.session.versionId}/`,
    )
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
    await expect(
      db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .where('id', '=', OWNER.workspaceId)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ storage_used_bytes: 0 })
    await expect(
      db
        .selectFrom('workspace_members')
        .select('pending_uploads')
        .where('workspace_id', '=', OWNER.workspaceId)
        .where('user_id', '=', OWNER.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ pending_uploads: 0 })
  })

  test('external posting bills the project workspace for storage, contributor, R2 prefix, and ownership', async () => {
    await seedExternalProject(db)
    const begun = await beginStaticSiteBundleUploadSession(
      db,
      OWNER,
      EXT_PROJECT,
      null,
    )
    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    // The R2 prefix is keyed by the project workspace, not the poster's.
    expect(begun.session.r2Prefix.startsWith(`${EXT_WS}/`)).toBe(true)
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })

    const result = await begun.session.commit('private')
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return

    const shareable = await db
      .selectFrom('shareables')
      .select(['workspace_id', 'owner_user_id', 'container_id'])
      .where('id', '=', result.id)
      .executeTakeFirstOrThrow()
    expect(shareable.workspace_id).toBe(EXT_WS)
    expect(shareable.owner_user_id).toBe(OWNER.id)
    expect(shareable.container_id).toBe(EXT_PROJECT)

    const projectWs = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    expect(projectWs.storage_used_bytes).toBe(16)
    const posterWs = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(posterWs.storage_used_bytes).toBe(0)

    const projectContributor = await db
      .selectFrom('workspace_members')
      .select(['first_contributed_at', 'pending_uploads'])
      .where('workspace_id', '=', EXT_WS)
      .where('user_id', '=', OWNER.id)
      .executeTakeFirstOrThrow()
    expect(projectContributor.first_contributed_at).not.toBeNull()
    expect(projectContributor.pending_uploads).toBe(0)
    const posterContributor = await db
      .selectFrom('workspace_members')
      .select('user_id')
      .where('workspace_id', '=', OWNER.workspaceId)
      .where('user_id', '=', OWNER.id)
      .executeTakeFirst()
    expect(posterContributor).toBeUndefined()
  })

  test('external static_site posting to plus workspace is rejected when over storage quota', async () => {
    await seedExternalProject(db, {
      plan: 'plus',
      storageUsedBytes: PLAN_STORAGE_QUOTA_BYTES.plus,
    })
    const begun = await beginStaticSiteBundleUploadSession(
      db,
      OWNER,
      EXT_PROJECT,
      null,
    )
    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')

    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'quota-exceeded' })

    const projectWs = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    expect(projectWs.storage_used_bytes).toBe(PLAN_STORAGE_QUOTA_BYTES.plus)
  })

  test('external static_site posting to contracted team workspace succeeds over storage quota and still accounts', async () => {
    await seedExternalProject(db, {
      plan: 'team',
      stripeSubscriptionStatus: 'active',
      storageQuotaBytes: 10,
      storageUsedBytes: 10,
    })
    const begun = await beginStaticSiteBundleUploadSession(
      db,
      OWNER,
      EXT_PROJECT,
      null,
    )
    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })

    const result = await begun.session.commit('private')
    expect(result.kind).toBe('ok')
    const projectWs = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    expect(projectWs.storage_used_bytes).toBe(10 + 16)
  })

  test('external static_site posting blocks new contributors at the upload guardrail while existing contributors continue', async () => {
    await seedExternalProject(db)
    for (let i = 0; i < 3; i++) {
      await seedExternalContributorFiller(db, `ext-s-${i}`)
    }
    const begun = await beginStaticSiteBundleUploadSession(
      db,
      OWNER,
      EXT_PROJECT,
      null,
      { contributorGuardrailLimit: 3 },
    )
    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await begun.session.addFile(siteFile('/index.html', 16, 'text/html'))

    const result = await begun.session.commit('private')
    expect(result).toEqual({ kind: 'contributor-limit-exceeded' })
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: EXT_WS,
        user_id: OWNER.id,
        role: 'member',
        status: 'active',
        first_contributed_at: '2026-05-22T00:00:00.000Z',
        last_contributed_at: '2026-05-22T00:00:00.000Z',
        pending_uploads: 0,
        removed_at: null,
        removed_by: null,
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()
    const existing = await beginStaticSiteBundleUploadSession(
      db,
      OWNER,
      EXT_PROJECT,
      null,
      { contributorGuardrailLimit: 3 },
    )
    expect(existing.kind).toBe('ok')
  })

  test('cross-workspace static_site posting is rejected when the workspace policy is disabled', async () => {
    await seedExternalProject(db, {
      plan: 'team',
      externalPostingEnabled: false,
    })
    const begun = await beginStaticSiteBundleUploadSession(
      db,
      OWNER,
      EXT_PROJECT,
      null,
    )
    expect(begun).toEqual({ kind: 'invalid-container' })
  })

  test('cross-workspace static_site posting is rejected for a viewer-only relationship', async () => {
    await seedExternalProject(db, { role: 'viewer' })
    const begun = await beginStaticSiteBundleUploadSession(
      db,
      OWNER,
      EXT_PROJECT,
      null,
    )
    expect(begun).toEqual({ kind: 'invalid-container' })
  })

  test('external static_site batch failure releases the project workspace slot and quota', async () => {
    await seedExternalProject(db)
    const begun = await beginStaticSiteBundleUploadSession(
      db,
      OWNER,
      EXT_PROJECT,
      null,
    )
    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await begun.session.addFile(siteFile('/index.html', 16, 'text/html'))
    sqliteRef.failNextBatch = true

    const result = await begun.session.commit('private')
    expect(result).toEqual({ kind: 'storage-failed' })
    const projectWs = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    expect(projectWs.storage_used_bytes).toBe(0)
    const projectContributor = await db
      .selectFrom('workspace_members')
      .select(['user_id', 'pending_uploads', 'first_contributed_at'])
      .where('workspace_id', '=', EXT_WS)
      .where('user_id', '=', OWNER.id)
      .executeTakeFirstOrThrow()
    expect(projectContributor).toEqual({
      user_id: OWNER.id,
      pending_uploads: 0,
      first_contributed_at: null,
    })
  })
})

describe('generateUniqueShareableId', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    const fixture = createD1BatchFixture({ sqlite: sqliteRef })
    db = fixture.db
    sqliteRef.current = fixture.sqlite
    sqliteRef.failNextBatch = false
    sqliteRef.beforeNextBatch = null
    nanoidMock.reset()
    storageMock.putArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifacts.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifactsByPrefix.mockReset().mockResolvedValue(undefined)
    await seed(db)
  })

  afterEach(async () => {
    await db.destroy()
    sqliteRef.current = null
    sqliteRef.beforeNextBatch = null
  })

  test('generates an alphanumeric 10 character id', async () => {
    const result = await generateUniqueShareableId(db)

    expect(result.kind).toBe('ok')
    if (result.kind === 'ok') {
      expect(result.id).toMatch(/^[0-9a-z]{10}$/)
    }
  })

  test('retries when the generated id collides with an existing shareable', async () => {
    await seedShareableWithVersions(db, {
      shareableId: 'collide1234',
      versions: [],
    })
    nanoidMock.push(ID_ALPHABET, 'collide1234', 'nextid0001')

    const result = await generateUniqueShareableId(db)

    expect(result).toEqual({ kind: 'ok', id: 'nextid0001' })
  })

  test('returns id-exhausted when all 5 retry attempts collide', async () => {
    await seedShareableWithVersions(db, {
      shareableId: 'collide1234',
      versions: [],
    })
    nanoidMock.push(ID_ALPHABET, ...Array(5).fill('collide1234'))

    const result = await generateUniqueShareableId(db)

    expect(result).toEqual({ kind: 'id-exhausted' })
  })

  test('createNewShareableFromFile issues ids through the unique generator', async () => {
    nanoidMock.push(ID_ALPHABET, 'smokeid001')

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('smoke.html', '<p>hello</p>'),
      visibility: 'private',
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') throw new Error('expected ok')
    expect(result.id).toBe('smokeid001')
    const row = await db
      .selectFrom('shareables')
      .select('id')
      .where('id', '=', 'smokeid001')
      .executeTakeFirstOrThrow()
    expect(row.id).toMatch(/^[0-9a-z]{10}$/)
  })

  test('uploadShareable returns id-exhausted when generator is exhausted', async () => {
    await seedShareableWithVersions(db, {
      shareableId: 'collide1234',
      versions: [],
    })
    nanoidMock.push(ID_ALPHABET, ...Array(5).fill('collide1234'))

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('exhaust.html', '<p>hi</p>'),
      visibility: 'private',
    })

    expect(result).toEqual({ kind: 'id-exhausted' })
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })
})

describe('StaticSiteBundleVersionUploadSession', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    const fixture = createD1BatchFixture({ sqlite: sqliteRef })
    db = fixture.db
    sqliteRef.current = fixture.sqlite
    sqliteRef.failNextBatch = false
    sqliteRef.beforeNextBatch = null
    nanoidMock.reset()
    storageMock.putArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifacts.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifactsByPrefix.mockReset().mockResolvedValue(undefined)
    await seed(db, { storageUsedBytes: 100 })
    await seedShareableWithVersions(db, {
      shareableId: 'bundle1',
      artifactKind: 'static_site',
      name: 'Old Site',
      derivedTitle: 'Old Site',
      versions: [
        { id: 'bv1', r2Key: 'ws-a/bundle1/bv1/index.html', sizeBytes: 100 },
      ],
    })
  })

  afterEach(async () => {
    await db.destroy()
    sqliteRef.current = null
    sqliteRef.beforeNextBatch = null
  })

  test('names the file and the 10 MB limit when a new version has one file too large', async () => {
    const before = await db.selectFrom('versions').selectAll().execute()
    const form = new FormData()
    form.append('file', siteFile('/index.html', 16, 'text/html'))
    form.append('file', siteFile('/assets/hero.png', 10 * MB + 1, 'image/png'))

    const response = await runStaticSiteVersionUpload(
      db,
      new Request('https://example.com/api/shareables/bundle1/versions', {
        method: 'POST',
        body: form,
      }),
      OWNER,
      'bundle1',
    )

    expect(response.status).toBe(413)
    await expect(response.json()).resolves.toEqual({
      error: {
        code: 'file-too-large',
        message: 'File is larger than 10 MB: /assets/hero.png',
      },
    })
    expect(await db.selectFrom('versions').selectAll().execute()).toEqual(
      before,
    )
  })

  test('denies unknown static-site authority before creating a session or writing blobs', async () => {
    const before = await db.selectFrom('versions').selectAll().execute()
    expect(
      await beginStaticSiteBundleVersionUploadSession(
        db,
        OWNER,
        'bundle1',
        null,
        {
          authority: { kind: 'unknown' } as unknown as CliAuthority,
        },
      ),
    ).toEqual({ kind: 'not-found' })
    expect(await db.selectFrom('versions').selectAll().execute()).toEqual(
      before,
    )
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('static-site commit SQL rejects authority that becomes unknown after lookup', async () => {
    const authority: CliAuthority = { kind: 'unrestricted' }
    const before = await db.selectFrom('versions').selectAll().execute()
    const begun = await beginStaticSiteBundleVersionUploadSession(
      db,
      OWNER,
      'bundle1',
      null,
      { authority },
    )
    if (begun.kind !== 'ok') throw new Error('Expected upload session')
    expect(
      await begun.session.addFile(siteFile('/index.html', 10, 'text/html')),
    ).toEqual({ kind: 'ok' })
    const digest = crypto.subtle.digest.bind(crypto.subtle)
    const digestSpy = vi
      .spyOn(crypto.subtle, 'digest')
      .mockImplementationOnce(async (...args) => {
        Object.assign(authority, { kind: 'unknown' })
        return digest(...args)
      })
    let deniedSql = false
    sqliteRef.beforeNextBatch = async (statements) => {
      deniedSql = statements.some((statement) =>
        statement.sql.includes('0 = 1'),
      )
    }
    try {
      expect((await begun.session.commitVersion()).kind).not.toBe('ok')
    } finally {
      digestSpy.mockRestore()
    }
    expect(deniedSql).toBe(true)
    expect(await db.selectFrom('versions').selectAll().execute()).toEqual(
      before,
    )
    expect(
      await db
        .selectFrom('shareables')
        .select('current_version_id')
        .where('id', '=', 'bundle1')
        .executeTakeFirstOrThrow(),
    ).toEqual({ current_version_id: 'bv1' })
    expect(storageMock.deleteArtifactsByPrefix).toHaveBeenCalled()
  })

  async function seedBaseFiles(paths = ['/index.html']) {
    for (const [index, path] of paths.entries()) {
      await db
        .insertInto('version_files')
        .values({
          id: `base-file-${index}`,
          version_id: 'bv1',
          path,
          r2_key: `ws-a/bundle1/bv1${path}`,
          size_bytes: 10,
          mime_type: path.endsWith('.html')
            ? 'text/html'
            : 'application/octet-stream',
          sha256: `hash-${index}`,
          scan_flags: 'base-flags',
          created_at: '2026-09-01',
        })
        .execute()
    }
    await db
      .updateTable('versions')
      .set({ size_bytes: paths.length * 10 })
      .where('id', '=', 'bv1')
      .execute()
    await db
      .updateTable('workspaces')
      .set({ storage_used_bytes: paths.length * 10 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
  }

  async function inherit(
    options: { baseVersionId?: string; deletePaths?: string[] } = {},
  ) {
    const begun = await beginStaticSiteBundleVersionUploadSession(
      db,
      OWNER,
      'bundle1',
      null,
      { baseVersionId: 'bv1', ...options },
    )
    if (begun.kind !== 'ok') throw new Error(`expected session: ${begun.kind}`)
    return begun.session
  }

  test('inherits ten UI objects and metadata, writing and reserving only replacement data', async () => {
    await seedBaseFiles([
      '/index.html',
      ...Array.from({ length: 9 }, (_, i) => `/ui/${i}.js`),
      '/data/a.parquet',
    ])
    const session = await inherit()
    expect(
      await session.addFile(
        siteFile('/data/a.parquet', 7, 'application/octet-stream'),
      ),
    ).toEqual({ kind: 'ok' })
    let statements: Array<{ sql: string; params: unknown[] }> = []
    sqliteRef.beforeNextBatch = async (stmts) => {
      statements = stmts
    }
    expect(await session.commitVersion()).toMatchObject({
      kind: 'ok',
      number: 2,
    })
    const files = await db
      .selectFrom('version_files')
      .selectAll()
      .where('version_id', '=', session.versionId)
      .execute()
    const { loadArtifactVersionSummaries } =
      await import('./artifact-version-summary.server')
    expect(
      (
        await loadArtifactVersionSummaries(
          db,
          await db
            .selectFrom('shareables')
            .select(['id', 'artifact_kind', 'retain_versions'])
            .where('id', 'in', ['bundle1'])
            .execute(),
        )
      ).get('bundle1'),
    ).toMatchObject({
      version_count: 2,
      total_size_bytes: 217,
    })
    expect(files).toHaveLength(11)
    expect(files.filter((file) => file.path !== '/data/a.parquet')).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          path: '/index.html',
          r2_key: 'ws-a/bundle1/bv1/index.html',
          size_bytes: 10,
          sha256: 'hash-0',
          mime_type: 'text/html',
          scan_flags: 'base-flags',
        }),
      ]),
    )
    expect(files.find((file) => file.path === '/data/a.parquet')?.r2_key).toBe(
      `${session.r2Prefix}data/a.parquet`,
    )
    expect(storageMock.putArtifact).toHaveBeenCalledTimes(1)
    expect(
      await db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .where('id', '=', OWNER.workspaceId)
        .executeTakeFirstOrThrow(),
    ).toEqual({ storage_used_bytes: 117 })
    const expectedHash = Buffer.from(
      new Uint8Array(
        await crypto.subtle.digest(
          'SHA-256',
          new TextEncoder().encode(
            files
              .map((file) => `${file.path}\0${file.size_bytes}\0${file.sha256}`)
              .sort()
              .join('\n'),
          ),
        ),
      ),
    ).toString('base64url')
    expect(
      await db
        .selectFrom('versions')
        .select(['r2_key', 'size_bytes', 'sha256'])
        .where('id', '=', session.versionId)
        .executeTakeFirstOrThrow(),
    ).toEqual({
      r2_key: 'ws-a/bundle1/bv1/index.html',
      size_bytes: 107,
      sha256: expectedHash,
    })
    expect(
      await db
        .selectFrom('shareables')
        .select(['name', 'derived_title'])
        .where('id', '=', 'bundle1')
        .executeTakeFirstOrThrow(),
    ).toEqual({ name: 'Old Site', derived_title: 'Old Site' })
    const inherited = statements.find((statement) =>
      statement.sql.includes('randomblob'),
    )
    expect(inherited?.sql).toMatch(/insert into "version_files".*select/i)
    expect(inherited?.sql).toContain('current_version_id')
    expect(inherited?.params).not.toContain('base-flags')
  })

  test('delete-only updates exclude over 100 normalized paths without copying or reserving bytes', async () => {
    const paths = Array.from({ length: 120 }, (_, i) => `/data/${i}.json`)
    await seedBaseFiles(['/index.html', ...paths])
    const session = await inherit({ deletePaths: [...paths, './data/0.json'] })
    expect((await session.commitVersion()).kind).toBe('ok')
    expect(
      await db
        .selectFrom('version_files')
        .select('path')
        .where('version_id', '=', session.versionId)
        .execute(),
    ).toEqual([{ path: '/index.html' }])
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
    expect(
      await db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .where('id', '=', OWNER.workspaceId)
        .executeTakeFirstOrThrow(),
    ).toEqual({ storage_used_bytes: 1210 })
    expect(
      await db
        .selectFrom('version_files')
        .select('id')
        .where('version_id', '=', 'bv1')
        .execute(),
    ).toHaveLength(121)
  })

  test('rejects overlap, missing resulting entrypoint, and case-only collisions', async () => {
    await seedBaseFiles(['/index.html', '/App.js'])
    const overlap = await inherit({ deletePaths: ['App.js'] })
    expect(
      await overlap.addFile(siteFile('/App.js', 1, 'text/javascript')),
    ).toEqual({ kind: 'validation-failed' })
    await overlap.abort()
    const missing = await inherit({ deletePaths: ['index.html'] })
    expect(await missing.commitVersion()).toEqual({
      kind: 'missing-entrypoint',
    })
    const collision = await inherit()
    await collision.addFile(siteFile('/app.js', 1, 'text/javascript'))
    expect(await collision.commitVersion()).toEqual({
      kind: 'duplicate-path',
      path: '/app.js',
    })
    const renamed = await inherit({ deletePaths: ['App.js'] })
    await renamed.addFile(siteFile('/app.js', 1, 'text/javascript'))
    expect((await renamed.commitVersion()).kind).toBe('ok')
  })

  test('rejects stale bases and compensates only sent bytes when the publish guard loses', async () => {
    await seedBaseFiles()
    expect(
      await beginStaticSiteBundleVersionUploadSession(
        db,
        OWNER,
        'bundle1',
        null,
        { baseVersionId: 'missing' },
      ),
    ).toEqual({ kind: 'version-conflict', currentVersionId: 'bv1' })
    const session = await inherit()
    await session.addFile(siteFile('/data.json', 7, 'application/json'))
    // This changes the pointer BEFORE the sequential batch, not concurrently.
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('shareables')
        .set({ current_version_id: null })
        .where('id', '=', 'bundle1')
        .execute()
    }
    expect(await session.commitVersion()).toEqual({
      kind: 'version-conflict',
      currentVersionId: null,
    })
    expect(
      await db
        .selectFrom('version_files')
        .select('id')
        .where('version_id', '=', session.versionId)
        .execute(),
    ).toEqual([])
    expect(
      await db
        .selectFrom('versions')
        .select('id')
        .where('id', '=', session.versionId)
        .execute(),
    ).toEqual([])
    expect(
      await db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .where('id', '=', OWNER.workspaceId)
        .executeTakeFirstOrThrow(),
    ).toEqual({ storage_used_bytes: 10 })
    expect(storageMock.deleteArtifactsByPrefix).toHaveBeenCalledWith(
      expect.anything(),
      session.r2Prefix,
    )
    expect(storageMock.deleteArtifact).not.toHaveBeenCalled()
  })

  test('checks resulting size again inside publication and leaves no partial manifest', async () => {
    await seedBaseFiles()
    const session = await inherit()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('version_files')
        .set({ size_bytes: 26 * 1024 * 1024 })
        .where('version_id', '=', 'bv1')
        .execute()
    }
    expect(await session.commitVersion()).toMatchObject({ kind: 'too-large' })
    expect(
      await db
        .selectFrom('versions')
        .select('id')
        .where('id', '=', session.versionId)
        .execute(),
    ).toEqual([])
    expect(
      await db
        .selectFrom('shareables')
        .select('current_version_id')
        .where('id', '=', 'bundle1')
        .executeTakeFirstOrThrow(),
    ).toEqual({ current_version_id: 'bv1' })
  })

  test.each(['versions', 'version_files'] as const)(
    'artifact deletion preserves keys referenced by another artifact through %s',
    async (reference) => {
      await seedBaseFiles(['/index.html', '/data.json'])
      await seedShareableWithVersions(db, {
        shareableId: 'other-site',
        artifactKind: reference === 'versions' ? 'html_page' : 'static_site',
        versions: [
          {
            id: 'other-v1',
            r2Key:
              reference === 'versions'
                ? 'ws-a/bundle1/bv1/index.html'
                : 'other.html',
            sizeBytes: 10,
          },
        ],
      })
      if (reference === 'version_files') {
        await db
          .insertInto('version_files')
          .values({
            id: 'other-f1',
            version_id: 'other-v1',
            path: '/index.html',
            r2_key: 'ws-a/bundle1/bv1/index.html',
            size_bytes: 10,
            sha256: 'hash-0',
            mime_type: 'text/html',
            created_at: '2026-09-01',
          })
          .execute()
      }
      expect(await deleteShareable(db, OWNER, 'bundle1')).toEqual({
        kind: 'ok',
      })
      expect(
        storageMock.deleteArtifacts.mock.calls.flatMap((call) => call[1]),
      ).toEqual(['ws-a/bundle1/bv1/data.json'])
      expect(
        await db
          .selectFrom('workspaces')
          .select('storage_used_bytes')
          .where('id', '=', OWNER.workspaceId)
          .executeTakeFirstOrThrow(),
      ).toEqual({ storage_used_bytes: 10 })
      expect(
        await db
          .selectFrom('versions')
          .select('id')
          .where('id', '=', 'other-v1')
          .executeTakeFirstOrThrow(),
      ).toEqual({ id: 'other-v1' })
    },
  )

  test('delete-only inheritance can reduce retained storage when the workspace is already over quota', async () => {
    await seedBaseFiles(['/index.html', '/data.json'])
    await db
      .updateTable('workspaces')
      .set({ storage_used_bytes: PLAN_STORAGE_QUOTA_BYTES.free + 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const session = await inherit({ deletePaths: ['/data.json'] })
    expect((await session.commitVersion()).kind).toBe('ok')
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('inheritance parameters on a non-static artifact are validation errors', async () => {
    await db
      .updateTable('shareables')
      .set({ artifact_kind: 'html_page' })
      .where('id', '=', 'bundle1')
      .execute()
    expect(
      await beginStaticSiteBundleVersionUploadSession(
        db,
        OWNER,
        'bundle1',
        null,
        { baseVersionId: 'bv1' },
      ),
    ).toEqual({ kind: 'validation-failed' })
    expect(
      await beginStaticSiteBundleVersionUploadSession(db, OWNER, 'bundle1'),
    ).toEqual({ kind: 'copy-forbidden' })
  })

  test('resulting file-count limits include inherited files, and deletions free manifest slots', async () => {
    await seedBaseFiles([
      '/index.html',
      ...Array.from({ length: 49 }, (_, i) => `/data/${i}.json`),
    ])
    const over = await inherit()
    await over.addFile(siteFile('/added.json', 1, 'application/json'))
    expect(await over.commitVersion()).toEqual({
      kind: 'too-many-files',
      limit: 50,
    })
    const fits = await inherit({ deletePaths: ['/data/0.json'] })
    await fits.addFile(siteFile('/added.json', 1, 'application/json'))
    expect((await fits.commitVersion()).kind).toBe('ok')
    expect(
      await db
        .selectFrom('version_files')
        .select('id')
        .where('version_id', '=', fits.versionId)
        .execute(),
    ).toHaveLength(50)
  })

  test('a sent entrypoint updates the title while an inherited markdown entrypoint keeps it', async () => {
    await seedBaseFiles(['/index.md', '/data.json'])
    const markdown = await inherit()
    expect((await markdown.commitVersion()).kind).toBe('ok')
    expect(
      await db
        .selectFrom('versions')
        .select(['entrypoint_path', 'fallback_to_index'])
        .where('id', '=', markdown.versionId)
        .executeTakeFirstOrThrow(),
    ).toEqual({ entrypoint_path: '/index.md', fallback_to_index: 0 })
    const html = await inherit({ baseVersionId: markdown.versionId })
    await html.addFile(
      siteTextFile('/index.html', '<title>Updated Site</title>', 'text/html'),
    )
    expect((await html.commitVersion()).kind).toBe('ok')
    expect(
      await db
        .selectFrom('shareables')
        .select(['name', 'derived_title'])
        .where('id', '=', 'bundle1')
        .executeTakeFirstOrThrow(),
    ).toEqual({ name: 'Updated Site', derived_title: 'Updated Site' })
    expect(
      await db
        .selectFrom('versions')
        .select(['entrypoint_path', 'fallback_to_index'])
        .where('id', '=', html.versionId)
        .executeTakeFirstOrThrow(),
    ).toEqual({ entrypoint_path: '/index.html', fallback_to_index: 1 })
  })

  test.each([
    '../secret.json',
    'data/file?query',
    '',
    'a/'.repeat(11) + 'data.json',
    'a'.repeat(257),
  ])('rejects malformed deletion %s before writing R2', async (path) => {
    expect(
      await beginStaticSiteBundleVersionUploadSession(
        db,
        OWNER,
        'bundle1',
        null,
        { baseVersionId: 'bv1', deletePaths: [path] },
      ),
    ).toEqual({ kind: 'validation-failed' })
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('retain-one publication preserves inherited objects and releases only replaced data', async () => {
    await seedBaseFiles(['/index.html', '/data.json'])
    await db
      .updateTable('shareables')
      .set({ retain_versions: 1 })
      .where('id', '=', 'bundle1')
      .execute()
    const session = await inherit()
    await session.addFile(siteFile('/data.json', 7, 'application/json'))
    expect((await session.commitVersion()).kind).toBe('ok')
    expect(
      storageMock.deleteArtifacts.mock.calls.flatMap((call) => call[1]),
    ).toEqual(['ws-a/bundle1/bv1/data.json'])
    expect(
      await db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .where('id', '=', OWNER.workspaceId)
        .executeTakeFirstOrThrow(),
    ).toEqual({ storage_used_bytes: 17 })
    expect(
      await db
        .selectFrom('version_files')
        .select('r2_key')
        .where('version_id', '=', session.versionId)
        .where('path', '=', '/index.html')
        .executeTakeFirstOrThrow(),
    ).toEqual({ r2_key: 'ws-a/bundle1/bv1/index.html' })
  })

  test('artifact deletion releases shared entrypoints once', async () => {
    await seedBaseFiles(['/index.html', '/data.json'])
    const session = await inherit()
    expect((await session.commitVersion()).kind).toBe('ok')
    expect(await deleteShareable(db, OWNER, 'bundle1')).toEqual({ kind: 'ok' })
    expect(storageMock.deleteArtifacts).toHaveBeenCalledTimes(1)
    expect(storageMock.deleteArtifacts.mock.calls[0]?.[1]).toEqual([
      'ws-a/bundle1/bv1/index.html',
      'ws-a/bundle1/bv1/data.json',
    ])
    expect(
      await db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .where('id', '=', OWNER.workspaceId)
        .executeTakeFirstOrThrow(),
    ).toEqual({ storage_used_bytes: 0 })
    expect(await deleteShareable(db, OWNER, 'bundle1')).toEqual({
      kind: 'not-found',
    })
    expect(storageMock.deleteArtifacts).toHaveBeenCalledTimes(1)
  })

  test('returns its committed number when another publish prunes it before the batch returns', async () => {
    await db
      .updateTable('shareables')
      .set({ retain_versions: 1 })
      .where('id', '=', 'bundle1')
      .execute()
    const publishNext = async () => {
      const begun = await beginStaticSiteBundleVersionUploadSession(
        db,
        OWNER,
        'bundle1',
        null,
      )
      if (begun.kind !== 'ok') throw new Error('expected upload session')
      await begun.session.addFile(
        siteTextFile('/index.html', '<title>Next</title>', 'text/html'),
      )
      return begun.session.commitVersion()
    }
    sqliteRef.afterNextBatch = async () => {
      const next = await publishNext()
      expect(next).toMatchObject({ kind: 'ok', number: 3 })
    }
    try {
      const result = await publishNext()
      expect(result).toMatchObject({ kind: 'ok', number: 2 })
      if (result.kind !== 'ok') throw new Error('expected publication')
      expect(
        await db
          .selectFrom('versions')
          .select('id')
          .where('id', '=', result.versionId)
          .executeTakeFirst(),
      ).toBeUndefined()
      expect(
        await db
          .selectFrom('versions')
          .select('number')
          .where('shareable_id', '=', 'bundle1')
          .execute(),
      ).toEqual([{ number: 3 }])
    } finally {
      sqliteRef.afterNextBatch = null
    }
  })

  test('a pruning failure preserves a committed static-site version and its notification', async () => {
    await db
      .updateTable('shareables')
      .set({ retain_versions: 1 })
      .where('id', '=', 'bundle1')
      .execute()
    sqliteRef.current!.exec(
      "CREATE TRIGGER fail_retention BEFORE DELETE ON versions BEGIN SELECT RAISE(ABORT, 'prune failed'); END",
    )
    const log = vi.spyOn(console, 'error').mockImplementation(() => {})
    try {
      const begun = await beginStaticSiteBundleVersionUploadSession(
        db,
        OWNER,
        'bundle1',
        null,
      )
      if (begun.kind !== 'ok') throw new Error('expected upload session')
      await begun.session.addFile(
        siteTextFile('/index.html', '<title>Report</title>', 'text/html'),
      )
      expect(await begun.session.commitVersion()).toMatchObject({
        kind: 'ok',
        versionId: begun.session.versionId,
      })
      expect(artifactLiveMock.notifyVersionChanged).toHaveBeenCalledWith(
        begun.session.versionId,
      )
      expect(
        await db
          .selectFrom('shareables')
          .select('current_version_id')
          .where('id', '=', 'bundle1')
          .executeTakeFirstOrThrow(),
      ).toEqual({ current_version_id: begun.session.versionId })
      expect(log).toHaveBeenCalledWith(
        'version_retention_after_publish_failed',
        expect.objectContaining({ shareable_id: 'bundle1' }),
      )
    } finally {
      log.mockRestore()
    }
  })

  test('prunes static-site versions and all their file objects after committing', async () => {
    await db
      .updateTable('shareables')
      .set({ retain_versions: 1 })
      .where('id', '=', 'bundle1')
      .execute()
    let previousKeys = ['ws-a/bundle1/bv1/index.html']
    for (let number = 2; number <= 3; number++) {
      const begun = await beginStaticSiteBundleVersionUploadSession(
        db,
        OWNER,
        'bundle1',
        null,
      )
      if (begun.kind !== 'ok') throw new Error('expected upload session')
      await begun.session.addFile(
        siteTextFile('/index.html', '<title>Report</title>', 'text/html'),
      )
      await begun.session.addFile(
        siteTextFile('/data.json', '{"value":1}', 'application/json'),
      )
      expect((await begun.session.commitVersion()).kind).toBe('ok')
      expect(
        await db
          .selectFrom('versions')
          .select('number')
          .where('shareable_id', '=', 'bundle1')
          .execute(),
      ).toEqual([{ number }])
      for (const key of previousKeys)
        expect(storageMock.deleteArtifacts).toHaveBeenCalledWith(
          expect.anything(),
          expect.arrayContaining([key]),
        )
      previousKeys = (
        await db
          .selectFrom('version_files')
          .select('r2_key')
          .where('version_id', '=', begun.session.versionId)
          .execute()
      ).map((file) => file.r2_key)
      const version = await db
        .selectFrom('versions')
        .select('size_bytes')
        .where('id', '=', begun.session.versionId)
        .executeTakeFirstOrThrow()
      expect(
        await db
          .selectFrom('workspaces')
          .select('storage_used_bytes')
          .where('id', '=', OWNER.workspaceId)
          .executeTakeFirstOrThrow(),
      ).toEqual({ storage_used_bytes: version.size_bytes })
    }
  })

  test('static-site commits label and omission without inheriting prior text', async () => {
    for (const label of ['Restructured', undefined]) {
      const begun = await beginStaticSiteBundleVersionUploadSession(
        db,
        OWNER,
        'bundle1',
        null,
        label === undefined ? {} : { label },
      )
      if (begun.kind !== 'ok') throw new Error('expected ok')
      await begun.session.addFile(
        siteTextFile('/index.html', '<title>Report</title>', 'text/html'),
      )
      expect((await begun.session.commitVersion()).kind).toBe('ok')
      expect(
        await db
          .selectFrom('versions')
          .select('label')
          .where('id', '=', begun.session.versionId)
          .executeTakeFirstOrThrow(),
      ).toEqual({ label: label ?? null })
    }
    expect(
      await db
        .selectFrom('versions')
        .select('label')
        .where('label', '=', 'Restructured')
        .execute(),
    ).toEqual([{ label: 'Restructured' }])
  })

  test('adds a new static site version and keeps existing versions addressable', async () => {
    await seedProjectContainer(db)
    await insertGrants(db, 'bundle1', ['viewer@example.com'])
    await db
      .updateTable('shareables')
      .set({ container_id: 'project-a', visibility: 'project' })
      .where('id', '=', 'bundle1')
      .execute()
    const begun = await beginStaticSiteBundleVersionUploadSession(
      db,
      OWNER,
      'bundle1',
    )

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(
        siteTextFile('/index.html', '<title>New Site</title>', 'text/html'),
      ),
    ).resolves.toEqual({ kind: 'ok' })
    await expect(
      begun.session.addFile(siteFile('/assets/app.js', 12, 'text/javascript')),
    ).resolves.toEqual({ kind: 'ok' })

    const result = await begun.session.commitVersion()

    expect(result).toEqual({
      kind: 'ok',
      id: 'bundle1',
      number: 2,
      versionId: begun.session.versionId,
    })
    expect(artifactLiveMock.getByName).toHaveBeenCalledWith('bundle1')
    expect(artifactLiveMock.notifyVersionChanged).toHaveBeenCalledWith(
      begun.session.versionId,
    )
    const versionEvents = await db
      .selectFrom('events')
      .selectAll()
      .where('type', '=', 'version_published')
      .execute()
    expect(versionEvents).toHaveLength(1)
    expect(versionEvents[0]).toMatchObject({
      shareable_id: 'bundle1',
      subject_id: begun.session.versionId,
    })
    const shareable = await db
      .selectFrom('shareables')
      .select([
        'current_version_id',
        'name',
        'derived_title',
        'visibility',
        'container_id',
      ])
      .where('id', '=', 'bundle1')
      .executeTakeFirstOrThrow()
    expect(shareable).toEqual({
      current_version_id: begun.session.versionId,
      name: 'New Site',
      derived_title: 'New Site',
      visibility: 'project',
      container_id: 'project-a',
    })
    const grants = await db
      .selectFrom('shareable_grants')
      .select('granted_email')
      .where('shareable_id', '=', 'bundle1')
      .execute()
    expect(grants.map((grant) => grant.granted_email)).toEqual([
      'viewer@example.com',
    ])
    const contributors = await db
      .selectFrom('workspace_members')
      .select(['workspace_id', 'user_id'])
      .where('workspace_id', '=', OWNER.workspaceId)
      .execute()
    expect(contributors).toEqual([])
    const versions = await db
      .selectFrom('versions')
      .select(['id', 'shareable_id', 'artifact_kind'])
      .where('shareable_id', '=', 'bundle1')
      .orderBy('created_at', 'asc')
      .execute()
    expect(versions.map((version) => version.id)).toEqual([
      'bv1',
      begun.session.versionId,
    ])
    expect(versions.at(-1)).toMatchObject({
      shareable_id: 'bundle1',
      artifact_kind: 'static_site',
    })
    const versionFiles = await db
      .selectFrom('version_files')
      .select(['path', 'r2_key'])
      .where('version_id', '=', begun.session.versionId)
      .orderBy('path', 'asc')
      .execute()
    expect(versionFiles).toEqual([
      {
        path: '/assets/app.js',
        r2_key: `ws-a/bundle1/${begun.session.versionId}/assets/app.js`,
      },
      {
        path: '/index.html',
        r2_key: `ws-a/bundle1/${begun.session.versionId}/index.html`,
      },
    ])
    const workspace = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(workspace.storage_used_bytes).toBe(135)
  })

  test('rejects non-static targets before staging files', async () => {
    await seedShareableWithVersions(db, {
      shareableId: 'doc1',
      versions: [
        { id: 'dv1', r2Key: 'artifacts/doc1/dv1/index.html', sizeBytes: 10 },
      ],
    })

    const result = await beginStaticSiteBundleVersionUploadSession(
      db,
      OWNER,
      'doc1',
    )

    expect(result).toEqual({ kind: 'copy-forbidden' })
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('cleans up staged files and releases quota when version commit fails', async () => {
    const begun = await beginStaticSiteBundleVersionUploadSession(
      db,
      OWNER,
      'bundle1',
      null,
      { label: 'Rejected' },
    )

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })
    sqliteRef.failNextBatch = true
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const result = await begun.session.commitVersion()
    errorSpy.mockRestore()

    expect(result).toEqual({ kind: 'storage-failed' })
    expect(storageMock.deleteArtifactsByPrefix).toHaveBeenCalledWith(
      {},
      `ws-a/bundle1/${begun.session.versionId}/`,
    )
    const shareable = await db
      .selectFrom('shareables')
      .select('current_version_id')
      .where('id', '=', 'bundle1')
      .executeTakeFirstOrThrow()
    expect(shareable.current_version_id).toBe('bv1')
    const workspace = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(workspace.storage_used_bytes).toBe(100)
    expect(
      await db
        .selectFrom('versions')
        .select(['id', 'label'])
        .where('shareable_id', '=', 'bundle1')
        .execute(),
    ).toEqual([{ id: 'bv1', label: null }])
  })

  test('cleans up when the target stops matching before version commit', async () => {
    const begun = await beginStaticSiteBundleVersionUploadSession(
      db,
      OWNER,
      'bundle1',
      null,
      { label: 'Rejected' },
    )

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })
    await db
      .updateTable('shareables')
      .set({ artifact_kind: 'html_page' })
      .where('id', '=', 'bundle1')
      .execute()
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const result = await begun.session.commitVersion()
    errorSpy.mockRestore()

    expect(result).toEqual({ kind: 'storage-failed' })
    expect(storageMock.deleteArtifactsByPrefix).toHaveBeenCalledWith(
      {},
      `ws-a/bundle1/${begun.session.versionId}/`,
    )
    const versions = await db
      .selectFrom('versions')
      .select('id')
      .where('shareable_id', '=', 'bundle1')
      .orderBy('created_at', 'asc')
      .execute()
    expect(versions.map((version) => version.id)).toEqual(['bv1'])
    const workspace = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(workspace.storage_used_bytes).toBe(100)
    expect(
      await db
        .selectFrom('versions')
        .select(['id', 'label'])
        .where('shareable_id', '=', 'bundle1')
        .execute(),
    ).toEqual([{ id: 'bv1', label: null }])
  })

  test('cleans up staged files when the bundle is missing an entrypoint', async () => {
    const begun = await beginStaticSiteBundleVersionUploadSession(
      db,
      OWNER,
      'bundle1',
    )

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/assets/app.js', 16, 'text/javascript')),
    ).resolves.toEqual({ kind: 'ok' })

    const result = await begun.session.commitVersion()

    expect(result).toEqual({ kind: 'missing-entrypoint' })
    expect(storageMock.deleteArtifactsByPrefix).toHaveBeenCalledWith(
      {},
      `ws-a/bundle1/${begun.session.versionId}/`,
    )
    const workspace = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(workspace.storage_used_bytes).toBe(100)
  })

  test('cleans up staged files without changing existing storage when over quota', async () => {
    const begun = await beginStaticSiteBundleVersionUploadSession(
      db,
      OWNER,
      'bundle1',
      null,
      { label: 'Rejected' },
    )

    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await expect(
      begun.session.addFile(siteFile('/index.html', 16, 'text/html')),
    ).resolves.toEqual({ kind: 'ok' })
    await db
      .updateTable('workspaces')
      .set({ storage_used_bytes: PLAN_STORAGE_QUOTA_BYTES.free - 10 })
      .where('id', '=', OWNER.workspaceId)
      .execute()

    const result = await begun.session.commitVersion()

    expect(result).toEqual({ kind: 'quota-exceeded' })
    expect(storageMock.deleteArtifactsByPrefix).toHaveBeenCalledWith(
      {},
      `ws-a/bundle1/${begun.session.versionId}/`,
    )
    const workspace = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(workspace.storage_used_bytes).toBe(
      PLAN_STORAGE_QUOTA_BYTES.free - 10,
    )
    expect(
      await db
        .selectFrom('versions')
        .select(['id', 'label'])
        .where('shareable_id', '=', 'bundle1')
        .execute(),
    ).toEqual([{ id: 'bv1', label: null }])
  })
})

describe('createVersion', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    const fixture = createD1BatchFixture({ sqlite: sqliteRef })
    db = fixture.db
    sqliteRef.current = fixture.sqlite
    sqliteRef.failNextBatch = false
    sqliteRef.beforeNextBatch = null
    nanoidMock.reset()
    artifactLiveMock.getByName.mockClear()
    artifactLiveMock.notifyVersionChanged.mockClear()
    storageMock.putArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifacts.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifactsByPrefix.mockReset().mockResolvedValue(undefined)
    await seed(db)
    await seedShareableWithVersions(db, {
      shareableId: 'share1',
      versions: [
        { id: 'v1', r2Key: 'artifacts/share1/v1/index.html', sizeBytes: 100 },
      ],
    })
  })

  afterEach(async () => {
    await db.destroy()
    sqliteRef.current = null
    sqliteRef.beforeNextBatch = null
  })

  test('denies unknown authority before owner metadata, settings, version, and move changes', async () => {
    const authority = { kind: 'unknown' } as unknown as CliAuthority
    const before = await db.selectFrom('shareables').selectAll().execute()
    const versions = await db.selectFrom('versions').selectAll().execute()
    expect(
      await updateShareableMetadata(db, OWNER, 'share1', {}, authority),
    ).toEqual({ kind: 'not-found' })
    expect(
      await updateShareableMetadata(
        db,
        OWNER,
        'share1',
        { titleOverride: 'Changed' },
        authority,
      ),
    ).toEqual({ kind: 'not-found' })
    expect(
      await editShareableSettings(
        db,
        OWNER,
        'share1',
        { title: 'Changed' },
        authority,
      ),
    ).toEqual({ kind: 'not-found' })
    expect(
      await moveShareableContainer(
        db,
        OWNER,
        'share1',
        { type: 'inbox' },
        authority,
      ),
    ).toEqual({ kind: 'not-found' })
    expect(
      await createVersion({
        db,
        user: OWNER,
        shareableId: 'share1',
        file: htmlFile('index.html', '<p>Changed</p>'),
        authority,
      }),
    ).toEqual({ kind: 'not-found' })
    expect(await db.selectFrom('shareables').selectAll().execute()).toEqual(
      before,
    )
    expect(await db.selectFrom('versions').selectAll().execute()).toEqual(
      versions,
    )
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('commit SQL denies authority that becomes unknown after the writable lookup', async () => {
    const authority: CliAuthority = { kind: 'unrestricted' }
    const before = await db.selectFrom('versions').selectAll().execute()
    storageMock.putArtifact.mockImplementationOnce(async () => {
      Object.assign(authority, { kind: 'unknown' })
    })
    const result = await createVersion({
      db,
      user: OWNER,
      shareableId: 'share1',
      file: htmlFile('index.html', '<p>Changed</p>'),
      authority,
    })
    expect(result.kind).not.toBe('ok')
    expect(await db.selectFrom('versions').selectAll().execute()).toEqual(
      before,
    )
    expect(
      await db
        .selectFrom('shareables')
        .select('current_version_id')
        .where('id', '=', 'share1')
        .executeTakeFirstOrThrow(),
    ).toEqual({ current_version_id: 'v1' })
    expect(storageMock.deleteArtifact).toHaveBeenCalled()
  })

  test('returns its committed number when another publish prunes it before the batch returns', async () => {
    await db
      .updateTable('shareables')
      .set({ retain_versions: 1 })
      .where('id', '=', 'share1')
      .execute()
    const publishNext = () =>
      createVersion({
        db,
        user: OWNER,
        shareableId: 'share1',
        file: htmlFile('index.html', '<p>Next</p>'),
      })
    sqliteRef.afterNextBatch = async () => {
      const next = await publishNext()
      expect(next).toMatchObject({ kind: 'ok', number: 3 })
    }
    try {
      const result = await publishNext()
      expect(result).toMatchObject({ kind: 'ok', number: 2 })
      if (result.kind !== 'ok') throw new Error('expected publication')
      expect(
        await db
          .selectFrom('versions')
          .select('id')
          .where('id', '=', result.versionId)
          .executeTakeFirst(),
      ).toBeUndefined()
      expect(
        await db
          .selectFrom('versions')
          .select('number')
          .where('shareable_id', '=', 'share1')
          .execute(),
      ).toEqual([{ number: 3 }])
    } finally {
      sqliteRef.afterNextBatch = null
    }
  })

  test.each(['lookup', 'delete'])(
    'a pruning %s failure preserves single-file publication and notification',
    async (failure) => {
      let lookup: ReturnType<typeof vi.spyOn> | undefined
      if (failure === 'delete') {
        await db
          .updateTable('shareables')
          .set({ retain_versions: 1 })
          .where('id', '=', 'share1')
          .execute()
        sqliteRef.current!.exec(
          "CREATE TRIGGER fail_retention BEFORE DELETE ON versions BEGIN SELECT RAISE(ABORT, 'prune failed'); END",
        )
      } else {
        // Unset artifacts also perform the lookup; fail only after publication.
        sqliteRef.afterNextBatch = () => {
          lookup = vi.spyOn(db, 'selectFrom').mockImplementationOnce(() => {
            throw new Error('prune lookup failed')
          })
        }
      }
      const log = vi.spyOn(console, 'error').mockImplementation(() => {})
      try {
        const result = await createVersion({
          db,
          user: OWNER,
          shareableId: 'share1',
          file: htmlFile('index.html', '<p>Updated</p>'),
        })
        expect(result.kind).toBe('ok')
        if (result.kind !== 'ok') throw new Error('expected publication')
        expect(artifactLiveMock.notifyVersionChanged).toHaveBeenCalledWith(
          result.versionId,
        )
        expect(
          await db
            .selectFrom('shareables')
            .select('current_version_id')
            .where('id', '=', 'share1')
            .executeTakeFirstOrThrow(),
        ).toEqual({ current_version_id: result.versionId })
        expect(log).toHaveBeenCalledWith(
          'version_retention_after_publish_failed',
          expect.objectContaining({ shareable_id: 'share1' }),
        )
      } finally {
        lookup?.mockRestore()
        log.mockRestore()
        sqliteRef.afterNextBatch = null
      }
    },
  )

  test('publishes a new PDF version of a pdf artifact under the version precondition', async () => {
    await seedShareableWithVersions(db, {
      shareableId: 'pdf1',
      artifactKind: 'pdf',
      name: 'report.pdf',
      derivedTitle: null,
      versions: [
        { id: 'pv1', r2Key: 'artifacts/pdf1/pv1/original.pdf', sizeBytes: 20 },
      ],
    })
    const pdf = (text: string) =>
      new File([text], 'report.pdf', { type: 'application/pdf' })

    expect(
      await createVersion({
        db,
        user: OWNER,
        shareableId: 'pdf1',
        file: pdf('%PDF-1.4\n%stale\n'),
        expectedCurrentVersionId: 'stale',
      }),
    ).toEqual({ kind: 'version-conflict', currentVersionId: 'pv1' })

    const result = await createVersion({
      db,
      user: OWNER,
      shareableId: 'pdf1',
      file: pdf('%PDF-1.4\n%second\n'),
      expectedCurrentVersionId: 'pv1',
    })
    expect(result).toMatchObject({
      kind: 'ok',
      number: 2,
      artifactKind: 'pdf',
    })
    if (result.kind !== 'ok') throw new Error('expected publication')
    expect(storageMock.putArtifact).toHaveBeenLastCalledWith(
      expect.anything(),
      `artifacts/pdf1/${result.versionId}/original.pdf`,
      expect.any(ArrayBuffer),
      { contentType: 'application/pdf' },
    )
    expect(
      await db
        .selectFrom('shareables')
        .select(['artifact_kind', 'current_version_id', 'derived_title'])
        .where('id', '=', 'pdf1')
        .executeTakeFirstOrThrow(),
    ).toEqual({
      artifact_kind: 'pdf',
      current_version_id: result.versionId,
      derived_title: null,
    })
  })

  test('refuses to append text to a pdf artifact', async () => {
    await seedShareableWithVersions(db, {
      shareableId: 'pdf2',
      artifactKind: 'pdf',
      name: 'report.pdf',
      versions: [
        { id: 'pv2', r2Key: 'artifacts/pdf2/pv2/original.pdf', sizeBytes: 20 },
      ],
    })
    storageMock.getArtifact.mockClear()

    expect(await appendAs(db, OWNER, 'pdf2', '\nmore')).toEqual({
      kind: 'copy-forbidden',
    })
    expect(storageMock.getArtifact).not.toHaveBeenCalled()
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('refuses to append text to a video artifact', async () => {
    await seedShareableWithVersions(db, {
      shareableId: 'vid2',
      artifactKind: 'video',
      name: 'demo.mp4',
      versions: [
        { id: 'vv2', r2Key: 'artifacts/vid2/vv2/original.mp4', sizeBytes: 20 },
      ],
    })
    storageMock.getArtifact.mockClear()

    expect(await appendAs(db, OWNER, 'vid2', '\nmore')).toEqual({
      kind: 'copy-forbidden',
    })
    expect(storageMock.getArtifact).not.toHaveBeenCalled()
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test.each([false, true])(
    'prunes after each successful publication without renumbering (conditional: %s)',
    async (conditional) => {
      await db
        .updateTable('shareables')
        .set({ retain_versions: 1 })
        .where('id', '=', 'share1')
        .execute()
      await db
        .updateTable('workspaces')
        .set({ storage_used_bytes: 100 })
        .where('id', '=', OWNER.workspaceId)
        .execute()
      let current = 'v1'
      for (let number = 2; number <= 4; number++) {
        const file = htmlFile('index.html', `<p>Update ${number}</p>`)
        const result = await createVersion({
          db,
          user: OWNER,
          shareableId: 'share1',
          file,
          ...(conditional ? { expectedCurrentVersionId: current } : {}),
        })
        expect(result.kind).toBe('ok')
        if (result.kind !== 'ok') throw new Error('expected publication')
        expect(
          await db
            .selectFrom('versions')
            .select(['id', 'number'])
            .where('shareable_id', '=', 'share1')
            .execute(),
        ).toEqual([{ id: result.versionId, number }])
        expect(
          await db
            .selectFrom('workspaces')
            .select('storage_used_bytes')
            .where('id', '=', OWNER.workspaceId)
            .executeTakeFirstOrThrow(),
        ).toEqual({ storage_used_bytes: file.size })
        current = result.versionId
      }
      expect(storageMock.deleteArtifacts).toHaveBeenCalledTimes(3)
    },
  )

  test.each([false, true])(
    'persists a label and never inherits it (conditional insert: %s)',
    async (conditional) => {
      const labeled = await createVersion({
        db,
        user: OWNER,
        shareableId: 'share1',
        file: htmlFile('index.html', '<p>updated</p>'),
        label: 'Restructured',
        ...(conditional ? { expectedCurrentVersionId: 'v1' } : {}),
      })
      expect(labeled.kind).toBe('ok')
      if (labeled.kind !== 'ok') throw new Error('expected ok')
      expect(
        await db
          .selectFrom('versions')
          .select('label')
          .where('id', '=', labeled.versionId)
          .executeTakeFirstOrThrow(),
      ).toEqual({ label: 'Restructured' })
      const next = await createVersion({
        db,
        user: OWNER,
        shareableId: 'share1',
        file: htmlFile('index.html', '<p>again</p>'),
      })
      expect(next.kind).toBe('ok')
      if (next.kind !== 'ok') throw new Error('expected ok')
      expect(
        await db
          .selectFrom('versions')
          .select('label')
          .where('id', '=', next.versionId)
          .executeTakeFirstOrThrow(),
      ).toEqual({ label: null })
      expect(
        await db
          .selectFrom('versions')
          .select('label')
          .where('id', '=', labeled.versionId)
          .executeTakeFirstOrThrow(),
      ).toEqual({ label: 'Restructured' })
    },
  )

  test.each(['conflict', 'storage', 'quota'])(
    'failed labeled update leaves history unchanged: %s',
    async (failure) => {
      await db
        .updateTable('versions')
        .set({ label: 'Original' })
        .where('id', '=', 'v1')
        .execute()
      if (failure === 'storage')
        storageMock.putArtifact.mockRejectedValueOnce(
          new Error('storage unavailable'),
        )
      if (failure === 'quota')
        await db
          .updateTable('workspaces')
          .set({ storage_used_bytes: 104857600 })
          .where('id', '=', OWNER.workspaceId)
          .execute()
      const result = await createVersion({
        db,
        user: OWNER,
        shareableId: 'share1',
        file: htmlFile('index.html', '<p>updated</p>'),
        label: 'Rejected',
        ...(failure === 'conflict' ? { expectedCurrentVersionId: 'v0' } : {}),
      })
      expect(result.kind).toBe(
        failure === 'conflict'
          ? 'version-conflict'
          : failure === 'storage'
            ? 'storage-failed'
            : 'quota-exceeded',
      )
      expect(
        await db
          .selectFrom('versions')
          .select(['id', 'label'])
          .where('shareable_id', '=', 'share1')
          .execute(),
      ).toEqual([{ id: 'v1', label: 'Original' }])
    },
  )

  test('returns quota-exceeded and short-circuits before file.arrayBuffer when over quota', async () => {
    await db
      .updateTable('workspaces')
      .set({ storage_used_bytes: 104857600 - 10 })
      .where('id', '=', OWNER.workspaceId)
      .execute()

    const file = htmlFile('big.html', '<p>'.repeat(100))
    const arrayBufferSpy = vi.spyOn(file, 'arrayBuffer')

    const result = await createVersion({
      db,
      user: OWNER,
      shareableId: 'share1',
      file,
    })

    expect(result).toEqual({ kind: 'quota-exceeded' })
    expect(arrayBufferSpy).not.toHaveBeenCalled()
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test.each(['html_page', 'markdown_page'] as const)(
    'non-owner project collaborator appends exact %s bytes and preserves identity',
    async (artifactKind) => {
      await seedUser(db, 'collaborator')
      await seedContributor(db, 'collaborator')
      await seedProjectContainer(db)
      await db
        .updateTable('artifact_containers')
        .set({ base_visibility: 'workspace' })
        .where('id', '=', 'project-a')
        .execute()
      await db
        .updateTable('shareables')
        .set({
          visibility: 'project',
          container_id: 'project-a',
          artifact_kind: artifactKind,
        })
        .where('id', '=', 'share1')
        .execute()
      await db
        .updateTable('versions')
        .set({ artifact_kind: artifactKind })
        .where('id', '=', 'v1')
        .execute()
      const source = '<body>first</body>'
      storageMock.getArtifact.mockReset().mockResolvedValue({
        size: source.length,
        body: new Blob([source]).stream(),
      })
      const result = await appendAs(
        db,
        { ...OWNER, id: 'collaborator', email: 'collaborator@example.com' },
        'share1',
        'next',
      )
      expect(result.kind).toBe('ok')
      expect(
        new TextDecoder().decode(
          storageMock.putArtifact.mock.calls[0]?.[2] as ArrayBuffer,
        ),
      ).toBe(
        artifactKind === 'html_page'
          ? '<body>firstnext</body>'
          : '<body>first</body>next',
      )
      expect(
        await db
          .selectFrom('shareables')
          .select(['owner_user_id', 'name', 'visibility', 'container_id'])
          .where('id', '=', 'share1')
          .executeTakeFirstOrThrow(),
      ).toEqual({
        owner_user_id: OWNER.id,
        name: 'doc.html',
        visibility: 'project',
        container_id: 'project-a',
      })
    },
  )

  test('append denies a non-owner without version permission before reading source', async () => {
    await seedUser(db, 'collaborator')
    await seedContributor(db, 'collaborator')
    await db
      .updateTable('shareables')
      .set({ visibility: 'private' })
      .where('id', '=', 'share1')
      .execute()
    storageMock.getArtifact.mockReset()
    expect(
      await appendAs(db, { ...OWNER, id: 'collaborator' }, 'share1', 'next'),
    ).toEqual({ kind: 'not-found' })
    expect(storageMock.getArtifact).not.toHaveBeenCalled()
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('append rechecks collaborator membership at commit and compensates storage', async () => {
    await seedUser(db, 'collaborator')
    await seedContributor(db, 'collaborator')
    await db
      .updateTable('shareables')
      .set({ visibility: 'workspace' })
      .where('id', '=', 'share1')
      .execute()
    storageMock.getArtifact
      .mockReset()
      .mockResolvedValue({ size: 5, body: new Blob(['first']).stream() })
    const before = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('workspace_members')
        .set({ status: 'removed' })
        .where('user_id', '=', 'collaborator')
        .execute()
    }
    expect(
      await appendAs(db, { ...OWNER, id: 'collaborator' }, 'share1', 'next'),
    ).toEqual({ kind: 'not-found' })
    expect(
      await db
        .selectFrom('versions')
        .select('id')
        .where('shareable_id', '=', 'share1')
        .execute(),
    ).toEqual([{ id: 'v1' }])
    expect(
      await db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .where('id', '=', OWNER.workspaceId)
        .executeTakeFirstOrThrow(),
    ).toEqual(before)
    expect(storageMock.deleteArtifact).toHaveBeenCalledOnce()
  })

  test('metadata, placement, archive, restore and deletion signals observe committed inventory', async () => {
    await seedProjectContainer(db)
    searchSync.enabled = true
    let observed: Source[] | undefined
    searchSync.sync.mockImplementation(async (workspaceId: string) => {
      observed = await inventory(db, workspaceId).execute()
    })
    expect(
      await updateShareableMetadata(db, OWNER, 'share1', {
        titleOverride: 'Renamed',
      }),
    ).toMatchObject({ kind: 'ok' })
    await Promise.all(searchSync.tasks)
    expect(observed).toEqual([
      expect.objectContaining({ id: 'share1', title_override: 'Renamed' }),
    ])
    observed = undefined
    expect(
      await editShareableSettings(db, OWNER, 'share1', { title: 'Edited' }),
    ).toMatchObject({ kind: 'ok' })
    await Promise.all(searchSync.tasks)
    expect(observed).toEqual([
      expect.objectContaining({ id: 'share1', title_override: 'Edited' }),
    ])
    observed = undefined
    expect(
      await moveShareableContainer(db, OWNER, 'share1', {
        type: 'project',
        projectId: 'project-a',
      }),
    ).toMatchObject({ kind: 'ok' })
    await Promise.all(searchSync.tasks)
    expect(observed).toEqual([
      expect.objectContaining({ id: 'share1', container_id: 'project-a' }),
    ])
    observed = undefined
    expect(
      await archiveProjectContainer(
        db,
        OWNER.workspaceId,
        'project-a',
        OWNER.id,
      ),
    ).toBe('ok')
    await Promise.all(searchSync.tasks)
    expect(observed).toEqual([
      expect.objectContaining({ id: 'share1', container_id: 'project-a' }),
    ])
    observed = undefined
    expect(
      await unarchiveProjectContainer(
        db,
        OWNER.workspaceId,
        'project-a',
        OWNER.id,
      ),
    ).toBe('ok')
    await Promise.all(searchSync.tasks)
    expect(observed).toEqual([
      expect.objectContaining({ id: 'share1', container_id: 'project-a' }),
    ])
    observed = undefined
    expect(await deleteShareable(db, OWNER, 'share1')).toMatchObject({
      kind: 'ok',
    })
    await Promise.all(searchSync.tasks)
    expect(observed).toEqual([])
  })

  test.each([
    'new',
    'update',
    'append',
    'static-new',
    'static-version',
  ] as const)(
    '%s commits notify an adapter that observes the published D1 inventory',
    async (path) => {
      searchSync.enabled = true
      const observed: Source[][] = []
      searchSync.sync.mockImplementation(async (workspaceId: string) => {
        observed.push(await inventory(db, workspaceId).execute())
      })
      let versionId: string
      if (path === 'static-new' || path === 'static-version') {
        const begun = await beginStaticSiteBundleUploadSession(db, OWNER)
        if (begun.kind !== 'ok') throw new Error('site admission failed')
        expect(
          await begun.session.addFile(
            siteTextFile('/index.md', '# Search site'),
          ),
        ).toEqual({ kind: 'ok' })
        const created = await begun.session.commit('private')
        if (created.kind !== 'ok') throw new Error('site creation failed')
        versionId = created.versionId
        if (path === 'static-version') {
          await Promise.all(searchSync.tasks)
          observed.length = 0
          const next = await beginStaticSiteBundleVersionUploadSession(
            db,
            OWNER,
            created.id,
            null,
            { baseVersionId: created.versionId },
          )
          if (next.kind !== 'ok')
            throw new Error('site version admission failed')
          expect(
            await next.session.addFile(
              siteTextFile('/index.md', '# Changed site'),
            ),
          ).toEqual({ kind: 'ok' })
          const committed = await next.session.commitVersion()
          if (committed.kind !== 'ok') throw new Error('site version failed')
          versionId = committed.versionId
        }
      } else {
        storageMock.getArtifact.mockResolvedValue({
          size: 9,
          body: new Blob(['<p>v1</p>']).stream(),
        })
        const result =
          path === 'new'
            ? await uploadShareable(db, OWNER, {
                file: htmlFile('search.html', '<p>searchbody</p>'),
                visibility: 'private',
              })
            : path === 'update'
              ? await createVersion({
                  db,
                  user: OWNER,
                  shareableId: 'share1',
                  file: htmlFile('search.html', '<p>searchbody</p>'),
                })
              : await appendAs(db, OWNER, 'share1', '<p>searchbody</p>')
        if (result.kind !== 'ok') throw new Error('publication failed')
        versionId = result.versionId
      }
      await Promise.all(searchSync.tasks)
      expect(
        observed
          .flat()
          .some(
            (row) =>
              row.current_version_id === versionId &&
              row.workspace_id === OWNER.workspaceId,
          ),
      ).toBe(true)
    },
  )

  test('a conflicting commit does not notify or promote a staged version', async () => {
    searchSync.enabled = true
    const result = await createVersion({
      db,
      user: OWNER,
      shareableId: 'share1',
      file: htmlFile('search.html', '<p>rejectedbody</p>'),
      expectedCurrentVersionId: 'stale-version',
    })
    expect(result.kind).toBe('version-conflict')
    await Promise.all(searchSync.tasks)
    expect(searchSync.sync).not.toHaveBeenCalled()
    expect(
      (
        await inventory(db, OWNER.workspaceId)
          .where('s.id', '=', 'share1')
          .executeTakeFirstOrThrow()
      ).current_version_id,
    ).toBe('v1')
  })

  test('appendShareable concatenates exactly and preserves the artifact name', async () => {
    storageMock.getArtifact.mockResolvedValue({
      size: 9,
      body: new Blob(['<p>v1</p>']).stream(),
    })

    const result = await appendAs(db, OWNER, 'share1', '\n<p>v2</p>')

    expect(result.kind).toBe('ok')
    const uploaded = storageMock.putArtifact.mock.calls[0]?.[2]
    expect(new TextDecoder().decode(uploaded as ArrayBuffer)).toBe(
      '<p>v1</p>\n<p>v2</p>',
    )
    const row = await db
      .selectFrom('shareables')
      .select('name')
      .where('id', '=', 'share1')
      .executeTakeFirstOrThrow()
    expect(row.name).toBe('doc.html')
  })

  test('appendShareable preserves Markdown source containing a body-close string', async () => {
    await db
      .updateTable('shareables')
      .set({ artifact_kind: 'markdown_page' })
      .where('id', '=', 'share1')
      .execute()
    await db
      .updateTable('versions')
      .set({ artifact_kind: 'markdown_page' })
      .where('id', '=', 'v1')
      .execute()
    const source = '# Example\n\nLiteral `</body>` text'
    storageMock.getArtifact.mockResolvedValue({
      size: new TextEncoder().encode(source).byteLength,
      body: new Blob([source]).stream(),
    })

    const result = await appendAs(db, OWNER, 'share1', '\n\n## Next')

    expect(result.kind).toBe('ok')
    const uploaded = storageMock.putArtifact.mock.calls[0]?.[2]
    expect(new TextDecoder().decode(uploaded as ArrayBuffer)).toBe(
      `${source}\n\n## Next`,
    )
  })

  test.each([
    ['</body>', '</body>'],
    ['</BODY   >', '</BODY   >'],
    ['</body\t\n\f\r >', '</body\t\n\f\r >'],
  ])(
    'appendShareable inserts HTML before the last body close: %s',
    async (close, expectedClose) => {
      const source = `<html><body>one${close}tail${close}</html>`
      storageMock.getArtifact.mockResolvedValue({
        size: source.length,
        body: new Blob([source]).stream(),
      })

      const result = await appendAs(db, OWNER, 'share1', '<script>x</script>')

      expect(result.kind).toBe('ok')
      const uploaded = storageMock.putArtifact.mock.calls[0]?.[2]
      expect(new TextDecoder().decode(uploaded as ArrayBuffer)).toBe(
        `<html><body>one${close}tail<script>x</script>${expectedClose}</html>`,
      )
    },
  )

  test('appendShareable falls back to the source end for invalid or absent HTML body closes', async () => {
    for (const source of [
      '<body>x</body foo>',
      '<body>x</body\u00a0>',
      '<body>x',
    ]) {
      storageMock.putArtifact.mockClear()
      storageMock.getArtifact.mockResolvedValue({
        size: new TextEncoder().encode(source).byteLength,
        body: new Blob([new TextEncoder().encode(source)]).stream(),
      })

      const result = await appendAs(db, OWNER, 'share1', '<style>x</style>')

      expect(result.kind).toBe('ok')
      const uploaded = storageMock.putArtifact.mock.calls[0]?.[2]
      expect(new TextDecoder().decode(uploaded as ArrayBuffer)).toBe(
        `${source}<style>x</style>`,
      )
    }
  })

  test('appendShareable treats a missing current source as retryable storage failure', async () => {
    storageMock.getArtifact.mockResolvedValue(null)

    const result = await appendAs(db, OWNER, 'share1', 'later')

    expect(result).toEqual({ kind: 'storage-failed' })
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('appendShareable preserves existing non-UTF-8 bytes', async () => {
    storageMock.getArtifact.mockResolvedValue({
      size: 2,
      body: new Blob([Uint8Array.from([0xff, 0xfe])]).stream(),
    })

    const result = await appendAs(db, OWNER, 'share1', 'A')

    expect(result.kind).toBe('ok')
    const uploaded = storageMock.putArtifact.mock.calls[0]?.[2]
    expect(Array.from(new Uint8Array(uploaded as ArrayBuffer))).toEqual([
      0xff, 0xfe, 0x41,
    ])

    const events = await db.selectFrom('events').selectAll().execute()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      type: 'version_published',
      shareable_id: 'share1',
      actor_user_id: OWNER.id,
    })
  })

  test('appendShareable preserves a concurrent update and compensates the losing upload', async () => {
    storageMock.getArtifact.mockResolvedValue({
      size: 9,
      body: new Blob(['<p>v1</p>']).stream(),
    })
    const before = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .insertInto('versions')
        .values({
          id: 'concurrent-v2',
          shareable_id: 'share1',
          artifact_kind: 'html_page',
          status: 'published',
          entrypoint_path: 'doc.html',
          r2_key: 'artifacts/share1/concurrent-v2/index.html',
          size_bytes: 12,
          sha256: 'concurrent',
          created_by_id: OWNER.id,
          created_at: '2026-07-26T00:00:00.000Z',
          published_at: '2026-07-26T00:00:00.000Z',
        })
        .execute()
      await db
        .updateTable('shareables')
        .set({ current_version_id: 'concurrent-v2' })
        .where('id', '=', 'share1')
        .execute()
    }

    const result = await appendAs(db, OWNER, 'share1', 'loser')

    expect(result).toEqual({
      kind: 'version-conflict',
      currentVersionId: 'concurrent-v2',
    })
    const shareable = await db
      .selectFrom('shareables')
      .select(['current_version_id', 'name'])
      .where('id', '=', 'share1')
      .executeTakeFirstOrThrow()
    expect(shareable).toEqual({
      current_version_id: 'concurrent-v2',
      name: 'doc.html',
    })
    const versions = await db
      .selectFrom('versions')
      .select('id')
      .where('shareable_id', '=', 'share1')
      .execute()
    expect(versions.map(({ id }) => id).sort()).toEqual(['concurrent-v2', 'v1'])
    const after = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(after.storage_used_bytes).toBe(before.storage_used_bytes)
    expect(storageMock.deleteArtifact).toHaveBeenCalledTimes(1)
    expect(await db.selectFrom('events').selectAll().execute()).toEqual([])
  })

  test('rejects replacing a static_site shareable with a single file', async () => {
    const containerId = await seedInboxContainer(db)
    await db
      .insertInto('shareables')
      .values({
        id: 'bundle1',
        workspace_id: 'ws-a',
        owner_user_id: 'owner-1',
        slug: null,
        name: 'index.html',
        derived_title: null,
        title_override: null,
        description: null,
        artifact_kind: 'static_site',
        visibility: 'private',
        current_version_id: 'bv1',
        view_count: 0,
        container_id: containerId,
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
        last_accessed_at: null,
      })
      .execute()
    await db
      .insertInto('versions')
      .values({
        id: 'bv1',
        shareable_id: 'bundle1',
        artifact_kind: 'static_site',
        status: 'published',
        entrypoint_path: '/index.html',
        r2_key: 'ws-a/bundle1/bv1/index.html',
        size_bytes: 100,
        sha256: 'sha-bundle',
        created_by_id: 'owner-1',
        created_at: '2026-05-22T00:00:00.000Z',
        published_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()
    const file = htmlFile('replacement.html', '<p>replacement</p>')
    const arrayBufferSpy = vi.spyOn(file, 'arrayBuffer')

    const result = await createVersion({
      db,
      user: OWNER,
      shareableId: 'bundle1',
      file,
    })

    expect(result).toEqual({ kind: 'copy-forbidden' })
    expect(arrayBufferSpy).not.toHaveBeenCalled()
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('keeps the version update successful when live notification fails', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    artifactLiveMock.notifyVersionChanged.mockRejectedValueOnce(
      new Error('live unavailable'),
    )

    try {
      const result = await createVersion({
        db,
        user: OWNER,
        shareableId: 'share1',
        file: htmlFile('replacement.html', '<p>replacement</p>'),
      })

      expect(result.kind).toBe('ok')
      if (result.kind !== 'ok') throw new Error('expected ok')
      expect(artifactLiveMock.getByName).toHaveBeenCalledWith('share1')
      expect(errorSpy).toHaveBeenCalledWith(
        'artifact_live_notify_failed',
        expect.objectContaining({
          event: 'version_changed',
          shareable_id: 'share1',
          current_version_id: result.versionId,
          err: expect.any(Error),
        }),
      )
    } finally {
      errorSpy.mockRestore()
    }
  })
})

describe('cross-workspace owner operations', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    const fixture = createD1BatchFixture({ sqlite: sqliteRef })
    db = fixture.db
    sqliteRef.current = fixture.sqlite
    sqliteRef.failNextBatch = false
    sqliteRef.beforeNextBatch = null
    nanoidMock.reset()
    storageMock.putArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifacts.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifactsByPrefix.mockReset().mockResolvedValue(undefined)
    await seed(db)
  })

  afterEach(async () => {
    await db.destroy()
    sqliteRef.current = null
    sqliteRef.beforeNextBatch = null
  })

  test('createVersion bills the project workspace and consumes no contributor slot', async () => {
    await seedExternalProject(db)
    const initialBody = '<p>external</p>'
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('ext.html', initialBody),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected ok')

    const contributorsBefore = await db
      .selectFrom('workspace_members')
      .select(db.fn.count<number>('user_id').as('c'))
      .where('workspace_id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    const projectStorageBefore = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    const posterStorageBefore = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(projectStorageBefore.storage_used_bytes).toBe(initialBody.length)
    expect(posterStorageBefore.storage_used_bytes).toBe(0)

    const newBody = '<p>updated version</p>'
    const result = await createVersion({
      db,
      user: OWNER,
      shareableId: uploaded.id,
      file: htmlFile('v2.html', newBody),
    })
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') throw new Error('expected ok')
    expect(artifactLiveMock.getByName).toHaveBeenCalledWith(uploaded.id)
    expect(artifactLiveMock.notifyVersionChanged).toHaveBeenCalledWith(
      result.versionId,
    )

    const projectStorageAfter = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    const posterStorageAfter = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(projectStorageAfter.storage_used_bytes).toBe(
      initialBody.length + newBody.length,
    )
    expect(posterStorageAfter.storage_used_bytes).toBe(0)

    const contributorsAfter = await db
      .selectFrom('workspace_members')
      .select(db.fn.count<number>('user_id').as('c'))
      .where('workspace_id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    expect(contributorsAfter.c).toBe(contributorsBefore.c)
  })

  test('createVersion rejects cross-workspace version upload when destination plan is free', async () => {
    await seedExternalProject(db)
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('ext.html', '<p>external</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected ok')

    await db
      .updateTable('workspaces')
      .set({ plan: 'free' })
      .where('id', '=', EXT_WS)
      .execute()

    storageMock.putArtifact.mockClear()

    const result = await createVersion({
      db,
      user: OWNER,
      shareableId: uploaded.id,
      file: htmlFile('v2.html', '<p>blocked</p>'),
    })

    expect(result).toEqual({ kind: 'invalid-container' })
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test('beginStaticSiteBundleVersionUploadSession rejects cross-workspace version when destination plan is free', async () => {
    await seedExternalProject(db)
    const begun = await beginStaticSiteBundleUploadSession(
      db,
      OWNER,
      EXT_PROJECT,
      null,
    )
    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await begun.session.addFile(siteFile('/index.html', 16, 'text/html'))
    const created = await begun.session.commit('private')
    expect(created.kind).toBe('ok')
    if (created.kind !== 'ok') throw new Error('expected ok')

    await db
      .updateTable('workspaces')
      .set({ plan: 'free' })
      .where('id', '=', EXT_WS)
      .execute()

    const versionBegun = await beginStaticSiteBundleVersionUploadSession(
      db,
      OWNER,
      created.id,
      null,
    )

    expect(versionBegun).toEqual({ kind: 'invalid-container' })
  })

  test('beginStaticSiteBundleVersionUploadSession allows cross-workspace version when policy allows it', async () => {
    await seedExternalProject(db)
    const begun = await beginStaticSiteBundleUploadSession(
      db,
      OWNER,
      EXT_PROJECT,
      null,
    )
    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await begun.session.addFile(siteFile('/index.html', 16, 'text/html'))
    const created = await begun.session.commit('private')
    expect(created.kind).toBe('ok')
    if (created.kind !== 'ok') throw new Error('expected ok')

    const versionBegun = await beginStaticSiteBundleVersionUploadSession(
      db,
      OWNER,
      created.id,
      null,
    )

    expect(versionBegun.kind).toBe('ok')
  })

  test('getOwnedShareableSummary returns cross-workspace owned artifacts', async () => {
    await seedExternalProject(db)
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('ext.html', '<p>external</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected ok')

    const summary = await getOwnedShareableSummary(db, OWNER, uploaded.id)
    expect(summary).not.toBeNull()
    expect(summary!.id).toBe(uploaded.id)
    expect(summary!.projectId).toBe(EXT_PROJECT)
  })

  test('getOwnedShareableSummary reports an unreadable artifact_kind as null', async () => {
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('kind.html', '<p>kind</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
      stableKey: null,
    })
    if (uploaded.kind !== 'ok') throw new Error('expected ok')
    expect(
      (await getOwnedShareableSummary(db, OWNER, uploaded.id))!.artifactKind,
    ).toBe('html_page')
    sqliteRef.current!.exec(
      `UPDATE shareables SET artifact_kind='from_the_future' WHERE id='${uploaded.id}'`,
    )
    expect(
      (await getOwnedShareableSummary(db, OWNER, uploaded.id))!.artifactKind,
    ).toBeNull()
  })

  test('updateShareableMetadata updates cross-workspace owned artifacts', async () => {
    await seedExternalProject(db)
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('ext.html', '<p>external</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected ok')

    const result = await updateShareableMetadata(db, OWNER, uploaded.id, {
      visibility: 'workspace',
      titleOverride: 'Custom Title',
    })
    expect(result).toEqual({ kind: 'ok', linkExpiresAt: null })

    const row = await db
      .selectFrom('shareables')
      .select(['visibility', 'title_override'])
      .where('id', '=', uploaded.id)
      .executeTakeFirstOrThrow()
    expect(row.visibility).toBe('workspace')
    expect(row.title_override).toBe('Custom Title')
    const event = await db
      .selectFrom('events')
      .select(['actor_user_id', 'payload'])
      .where('shareable_id', '=', uploaded.id)
      .where('type', '=', 'visibility_changed')
      .executeTakeFirstOrThrow()
    expect(event.actor_user_id).toBe(OWNER.id)
    expect(JSON.parse(event.payload!)).toEqual({
      from: 'private',
      to: 'workspace',
    })
  })

  test('metadata updates use the actual visibility after a stale pre-read', async () => {
    await seedExternalProject(db)
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('stale-visibility.html', '<p>external</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected ok')
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('shareables')
        .set({ visibility: 'link' })
        .where('id', '=', uploaded.id)
        .execute()
    }

    await expect(
      updateShareableMetadata(db, OWNER, uploaded.id, {
        visibility: 'workspace',
      }),
    ).resolves.toEqual({ kind: 'ok', linkExpiresAt: null })
    const event = await db
      .selectFrom('events')
      .select('payload')
      .where('shareable_id', '=', uploaded.id)
      .where('type', '=', 'visibility_changed')
      .executeTakeFirstOrThrow()
    expect(JSON.parse(event.payload!)).toEqual({
      from: 'link',
      to: 'workspace',
    })
  })

  test('a stale private pre-read does not advance an already-link publication', async () => {
    await seedShareableWithVersions(db, {
      shareableId: 'share1',
      versions: [],
    })
    await db
      .updateTable('workspaces')
      .set({ link_sharing_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const concurrentPublishedAt = new Date(Date.now() - 60_000).toISOString()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('shareables')
        .set({ visibility: 'link', updated_at: concurrentPublishedAt })
        .where('id', '=', 'share1')
        .execute()
    }

    await expect(
      updateShareableMetadata(db, OWNER, 'share1', { visibility: 'link' }),
    ).resolves.toMatchObject({ kind: 'ok' })
    await expect(
      db
        .selectFrom('link_publications')
        .select('latest_published_at')
        .where('shareable_id', '=', 'share1')
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ latest_published_at: concurrentPublishedAt })
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('a stale link pre-read records the actual private-to-link transition', async () => {
    await seedShareableWithVersions(db, {
      shareableId: 'share1',
      versions: [],
    })
    await db
      .updateTable('workspaces')
      .set({ link_sharing_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const originalPublishedAt = '2026-09-07T00:00:00.000Z'
    await db
      .updateTable('shareables')
      .set({ visibility: 'link', updated_at: originalPublishedAt })
      .where('id', '=', 'share1')
      .execute()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('shareables')
        .set({ visibility: 'private' })
        .where('id', '=', 'share1')
        .execute()
    }

    await expect(
      updateShareableMetadata(db, OWNER, 'share1', { visibility: 'link' }),
    ).resolves.toMatchObject({ kind: 'ok' })
    const publication = await db
      .selectFrom('link_publications')
      .select('latest_published_at')
      .where('shareable_id', '=', 'share1')
      .executeTakeFirstOrThrow()
    expect(publication.latest_published_at > originalPublishedAt).toBe(true)
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('a stale link pre-read still enforces quota on the actual private-to-link transition', async () => {
    await seedShareableWithVersions(db, {
      shareableId: 'share1',
      versions: [],
    })
    const now = new Date()
    await db
      .updateTable('workspaces')
      .set({ created_at: now.toISOString(), link_sharing_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const originalPublishedAt = new Date(now.getTime() - 60_000).toISOString()
    await db
      .updateTable('shareables')
      .set({ visibility: 'link', updated_at: originalPublishedAt })
      .where('id', '=', 'share1')
      .execute()
    await db
      .insertInto('link_publications')
      .values(
        Array.from({ length: 19 }, (_, index) => ({
          workspace_id: OWNER.workspaceId,
          shareable_id: `counted-${index}`,
          latest_published_at: new Date(
            now.getTime() - (index + 2) * 60_000,
          ).toISOString(),
        })),
      )
      .execute()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('shareables')
        .set({ visibility: 'private' })
        .where('id', '=', 'share1')
        .execute()
    }

    await expect(
      updateShareableMetadata(db, OWNER, 'share1', { visibility: 'link' }),
    ).resolves.toMatchObject({
      kind: 'link-publish-rate-limited',
      limit: 20,
    })
    await expect(
      db
        .selectFrom('shareables')
        .select('visibility')
        .where('id', '=', 'share1')
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ visibility: 'private' })
    await expect(
      db
        .selectFrom('link_publications')
        .select('latest_published_at')
        .where('shareable_id', '=', 'share1')
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ latest_published_at: originalPublishedAt })
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('rolls back link publication context when a metadata update matches no row', async () => {
    await seedShareableWithVersions(db, {
      shareableId: 'share1',
      versions: [],
    })
    await db
      .updateTable('workspaces')
      .set({ link_sharing_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    sqliteRef.beforeNextBatch = async () => {
      await db.deleteFrom('shareables').where('id', '=', 'share1').execute()
    }

    await expect(
      updateShareableMetadata(db, OWNER, 'share1', {
        visibility: 'link',
      }),
    ).resolves.toEqual({ kind: 'not-found' })
    await expect(
      db
        .selectFrom('events')
        .select('id')
        .where('type', '=', 'visibility_changed')
        .execute(),
    ).resolves.toHaveLength(0)
    await expect(
      db.selectFrom('link_publications').selectAll().execute(),
    ).resolves.toEqual([])
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('updateShareableMetadata clears expiry outside link and preserves omitted link expiry', async () => {
    await seedExternalProject(db)
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('ext.html', '<p>external</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected ok')

    const expiry = '2026-08-01T00:00:00.000Z'
    await db
      .updateTable('workspaces')
      .set({ link_expiry_default_days: 30 })
      .where('id', '=', EXT_WS)
      .execute()
    await db
      .updateTable('shareables')
      .set({ visibility: 'link', link_expires_at: expiry })
      .where('id', '=', uploaded.id)
      .execute()
    await db
      .updateTable('workspaces')
      .set({ link_sharing_enabled: 0 })
      .where('id', '=', EXT_WS)
      .execute()

    expect(
      await updateShareableMetadata(db, OWNER, uploaded.id, {
        titleOverride: 'Renamed',
      }),
    ).toEqual({ kind: 'ok', linkExpiresAt: expiry })
    let row = await db
      .selectFrom('shareables')
      .select(['visibility', 'link_expires_at'])
      .where('id', '=', uploaded.id)
      .executeTakeFirstOrThrow()
    expect(row).toEqual({ visibility: 'link', link_expires_at: expiry })
    await expect(
      db
        .selectFrom('events')
        .select('id')
        .where('shareable_id', '=', uploaded.id)
        .where('type', '=', 'visibility_changed')
        .execute(),
    ).resolves.toHaveLength(0)

    expect(
      await updateShareableMetadata(db, OWNER, uploaded.id, {
        visibility: 'private',
      }),
    ).toEqual({ kind: 'ok', linkExpiresAt: null })
    row = await db
      .selectFrom('shareables')
      .select(['visibility', 'link_expires_at'])
      .where('id', '=', uploaded.id)
      .executeTakeFirstOrThrow()
    expect(row).toEqual({ visibility: 'private', link_expires_at: null })
    const event = await db
      .selectFrom('events')
      .select(['actor_user_id', 'payload'])
      .where('shareable_id', '=', uploaded.id)
      .where('type', '=', 'visibility_changed')
      .executeTakeFirstOrThrow()
    expect(event.actor_user_id).toBe(OWNER.id)
    expect(JSON.parse(event.payload!)).toEqual({
      from: 'link',
      to: 'private',
    })
  })

  test('append honors verified external grants and denies unverified or revoked grants before source read', async () => {
    await seedExternalProject(db)
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', external_posting_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('shared.html', '<body>owner</body>'),
      visibility: 'private',
      grantEmails: ['ADMIN@CLIENT.EXAMPLE'],
    })
    if (uploaded.kind !== 'ok') throw new Error('setup failed')
    storageMock.getArtifact.mockReset()
    expect(
      await appendAs(
        db,
        { ...EXTERNAL_VIEWER, emailVerified: false },
        uploaded.id,
        'next',
      ),
    ).toEqual({ kind: 'not-found' })
    expect(storageMock.getArtifact).not.toHaveBeenCalled()
    storageMock.getArtifact.mockResolvedValueOnce({
      size: 18,
      body: new Blob(['<body>owner</body>']).stream(),
    })
    expect(
      (await appendAs(db, EXTERNAL_VIEWER, uploaded.id, 'next')).kind,
    ).toBe('ok')
    await db
      .deleteFrom('shareable_grants')
      .where('shareable_id', '=', uploaded.id)
      .execute()
    storageMock.getArtifact.mockClear()
    expect(await appendAs(db, EXTERNAL_VIEWER, uploaded.id, 'denied')).toEqual({
      kind: 'not-found',
    })
    expect(storageMock.getArtifact).not.toHaveBeenCalled()
  })

  test.each([
    { plan: 'plus', external_posting_enabled: 0 },
    { plan: 'free', external_posting_enabled: 1 },
  ] as const)(
    'append denies a verified external grantee before storage access with policy %j',
    async (policy) => {
      await seedExternalProject(db)
      const uploaded = await uploadShareable(db, OWNER, {
        file: htmlFile('shared.html', '<body>owner</body>'),
        visibility: 'private',
        grantEmails: [EXTERNAL_VIEWER.email],
      })
      if (uploaded.kind !== 'ok') throw new Error('setup failed')
      await db
        .updateTable('workspaces')
        .set(policy)
        .where('id', '=', OWNER.workspaceId)
        .execute()
      storageMock.getArtifact.mockReset().mockResolvedValue(null)
      storageMock.putArtifact.mockClear()

      expect(
        await appendAs(db, EXTERNAL_VIEWER, uploaded.id, 'denied'),
      ).toEqual({ kind: 'invalid-container' })
      expect(storageMock.getArtifact).not.toHaveBeenCalled()
      expect(storageMock.putArtifact).not.toHaveBeenCalled()
    },
  )

  test('verified external artifact grantee can create a version but cannot change metadata', async () => {
    await seedExternalProject(db)
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', external_posting_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('shared.html', '<p>owner</p>'),
      visibility: 'private',
      grantEmails: ['ADMIN@CLIENT.EXAMPLE'],
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected ok')

    await expect(
      canUpdateShareableVersion(db, EXTERNAL_VIEWER, uploaded.id),
    ).resolves.toBe(true)

    const result = await createVersion({
      db,
      user: EXTERNAL_VIEWER,
      shareableId: uploaded.id,
      file: htmlFile('external.html', '<p>external viewer</p>'),
      expectedCurrentVersionId: uploaded.versionId,
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') throw new Error('expected ok')
    await expect(
      db
        .selectFrom('versions')
        .select('created_by_id')
        .where('id', '=', result.versionId)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ created_by_id: EXTERNAL_VIEWER.id })
    await expect(
      db
        .selectFrom('shareables')
        .select(['name', 'derived_title'])
        .where('id', '=', uploaded.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ name: 'shared.html', derived_title: null })
    await expect(
      createVersion({
        db,
        user: EXTERNAL_VIEWER,
        shareableId: uploaded.id,
        file: htmlFile('stale.html', '<p>stale</p>'),
        expectedCurrentVersionId: uploaded.versionId,
      }),
    ).resolves.toEqual({
      kind: 'version-conflict',
      currentVersionId: result.versionId,
    })
    await expect(
      updateShareableMetadata(db, EXTERNAL_VIEWER, uploaded.id, {
        titleOverride: 'External rename',
      }),
    ).resolves.toEqual({ kind: 'not-found' })

    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: OWNER.workspaceId,
        user_id: EXTERNAL_VIEWER.id,
        role: 'member',
        status: 'removed',
        removed_at: '2026-09-02T00:00:00.000Z',
        created_at: '2026-08-01T00:00:00.000Z',
        updated_at: '2026-09-02T00:00:00.000Z',
      })
      .execute()
    await expect(
      canUpdateShareableVersion(db, EXTERNAL_VIEWER, uploaded.id),
    ).resolves.toBe(true)
  })

  test('external artifact grants still permit posting after target membership removal', async () => {
    await seedExternalProject(db)
    const uploaded = await uploadShareable(db, EXTERNAL_VIEWER, {
      file: htmlFile('owned-by-client.html', '<p>client</p>'),
      visibility: 'private',
      grantEmails: [OWNER.email],
      containerId: EXT_PROJECT,
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected ok')

    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: EXT_WS,
        user_id: OWNER.id,
        role: 'member',
        status: 'removed',
        removed_at: '2026-09-02T00:00:00.000Z',
        created_at: '2026-08-01T00:00:00.000Z',
        updated_at: '2026-09-02T00:00:00.000Z',
      })
      .execute()

    await expect(
      canUpdateShareableVersion(db, OWNER, uploaded.id),
    ).resolves.toBe(true)
    const result = await createVersion({
      db,
      user: OWNER,
      shareableId: uploaded.id,
      file: htmlFile('owner-after-removal.html', '<p>owner</p>'),
      expectedCurrentVersionId: uploaded.versionId,
    })
    expect(result.kind).toBe('ok')
  })

  test('external placement permits a contributor with no target membership row', async () => {
    await seedExternalProject(db)
    expect(
      await db
        .selectFrom('workspace_members')
        .select('user_id')
        .where('workspace_id', '=', EXT_WS)
        .where('user_id', '=', OWNER.id)
        .execute(),
    ).toEqual([])
    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('external.html', '<p>external</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
    })
    expect(result.kind).toBe('ok')
  })

  test('external project placement is denied after target membership removal', async () => {
    await seedExternalProject(db)
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: EXT_WS,
        user_id: OWNER.id,
        role: 'member',
        status: 'removed',
        removed_at: '2026-09-02T00:00:00.000Z',
        created_at: '2026-08-01T00:00:00.000Z',
        updated_at: '2026-09-02T00:00:00.000Z',
      })
      .execute()

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('external-after-removal.html', '<p>external</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
    })
    expect(result).toEqual({ kind: 'invalid-container' })
  })

  test('external artifact grant requires a verified current email and enabled posting policy', async () => {
    await seedExternalProject(db)
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', external_posting_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('shared.html', '<p>owner</p>'),
      visibility: 'private',
      grantEmails: [EXTERNAL_VIEWER.email],
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected ok')

    await expect(
      createVersion({
        db,
        user: { ...EXTERNAL_VIEWER, emailVerified: false },
        shareableId: uploaded.id,
        file: htmlFile('unverified.html', '<p>blocked</p>'),
      }),
    ).resolves.toEqual({ kind: 'not-found' })

    await db
      .updateTable('workspaces')
      .set({ external_posting_enabled: 0 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    await expect(
      canUpdateShareableVersion(db, EXTERNAL_VIEWER, uploaded.id),
    ).resolves.toBe(false)
    await expect(
      createVersion({
        db,
        user: EXTERNAL_VIEWER,
        shareableId: uploaded.id,
        file: htmlFile('disabled.html', '<p>blocked</p>'),
      }),
    ).resolves.toEqual({ kind: 'invalid-container' })
  })

  test('disabling external posting before commit rejects and compensates the upload', async () => {
    await seedExternalProject(db)
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', external_posting_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('shared.html', '<p>owner</p>'),
      visibility: 'private',
      grantEmails: [EXTERNAL_VIEWER.email],
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected ok')
    const storageBefore = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('workspaces')
        .set({ external_posting_enabled: 0 })
        .where('id', '=', OWNER.workspaceId)
        .execute()
    }

    const result = await createVersion({
      db,
      user: EXTERNAL_VIEWER,
      shareableId: uploaded.id,
      file: htmlFile('disabled-during-upload.html', '<p>blocked</p>'),
      expectedCurrentVersionId: uploaded.versionId,
    })

    expect(result).toEqual({ kind: 'invalid-container' })
    expect(storageMock.deleteArtifact).toHaveBeenCalledTimes(1)
    await expect(
      db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .where('id', '=', OWNER.workspaceId)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual(storageBefore)
  })

  test('revoking an external artifact grant before commit rejects and compensates the upload', async () => {
    await seedExternalProject(db)
    await db
      .updateTable('workspaces')
      .set({
        plan: 'plus',
        external_posting_enabled: 1,
        storage_used_bytes: 20,
      })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('shared.html', '<p>owner</p>'),
      visibility: 'private',
      grantEmails: [EXTERNAL_VIEWER.email],
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected ok')
    const storageBefore = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .deleteFrom('shareable_grants')
        .where('shareable_id', '=', uploaded.id)
        .where('granted_email', '=', EXTERNAL_VIEWER.email)
        .execute()
    }

    const result = await createVersion({
      db,
      user: EXTERNAL_VIEWER,
      shareableId: uploaded.id,
      file: htmlFile('revoked.html', '<p>revoked</p>'),
      expectedCurrentVersionId: uploaded.versionId,
      label: 'Rejected',
    })

    expect(result).toEqual({ kind: 'not-found' })
    expect(storageMock.deleteArtifact).toHaveBeenCalledTimes(1)
    expect(
      await db
        .selectFrom('versions')
        .select('label')
        .where('shareable_id', '=', uploaded.id)
        .execute(),
    ).toEqual([{ label: null }])
    await expect(
      db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .where('id', '=', OWNER.workspaceId)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual(storageBefore)
  })

  test('verified external artifact grantee can create a static-site version', async () => {
    await seedExternalProject(db)
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', external_posting_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const begun = await beginStaticSiteBundleUploadSession(db, OWNER)
    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') throw new Error('expected ok')
    await begun.session.addFile(
      siteTextFile('/index.html', '<title>Owner site</title>', 'text/html'),
    )
    const created = await begun.session.commit('private', [
      EXTERNAL_VIEWER.email,
    ])
    expect(created.kind).toBe('ok')
    if (created.kind !== 'ok') throw new Error('expected ok')

    const versionBegun = await beginStaticSiteBundleVersionUploadSession(
      db,
      EXTERNAL_VIEWER,
      created.id,
      null,
    )
    expect(versionBegun.kind).toBe('ok')
    if (versionBegun.kind !== 'ok') throw new Error('expected ok')
    await versionBegun.session.addFile(
      siteTextFile('/index.html', '<title>External site</title>', 'text/html'),
    )

    const result = await versionBegun.session.commitVersion()

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') throw new Error('expected ok')
    await expect(
      db
        .selectFrom('versions')
        .select('created_by_id')
        .where('id', '=', result.versionId)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ created_by_id: EXTERNAL_VIEWER.id })
    await expect(
      db
        .selectFrom('shareables')
        .select(['name', 'derived_title'])
        .where('id', '=', created.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ name: 'Owner site', derived_title: 'Owner site' })
  })

  test('external static-site update snapshots the current version by default', async () => {
    await seedExternalProject(db)
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', external_posting_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const initial = await beginStaticSiteBundleUploadSession(db, OWNER)
    expect(initial.kind).toBe('ok')
    if (initial.kind !== 'ok') throw new Error('expected ok')
    await initial.session.addFile(siteFile('/index.html', 16, 'text/html'))
    const created = await initial.session.commit('private', [
      EXTERNAL_VIEWER.email,
    ])
    expect(created.kind).toBe('ok')
    if (created.kind !== 'ok') throw new Error('expected ok')

    const external = await beginStaticSiteBundleVersionUploadSession(
      db,
      EXTERNAL_VIEWER,
      created.id,
    )
    expect(external.kind).toBe('ok')
    if (external.kind !== 'ok') throw new Error('expected ok')
    await external.session.addFile(siteFile('/index.html', 18, 'text/html'))

    const owner = await beginStaticSiteBundleVersionUploadSession(
      db,
      OWNER,
      created.id,
    )
    expect(owner.kind).toBe('ok')
    if (owner.kind !== 'ok') throw new Error('expected ok')
    await owner.session.addFile(siteFile('/index.html', 20, 'text/html'))
    const ownerResult = await owner.session.commitVersion()
    expect(ownerResult.kind).toBe('ok')
    if (ownerResult.kind !== 'ok') throw new Error('expected ok')

    await expect(external.session.commitVersion()).resolves.toEqual({
      kind: 'version-conflict',
      currentVersionId: ownerResult.versionId,
    })
  })

  test('static-site update reports policy revocation and compensates uploaded files', async () => {
    await seedExternalProject(db)
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', external_posting_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const initial = await beginStaticSiteBundleUploadSession(db, OWNER)
    expect(initial.kind).toBe('ok')
    if (initial.kind !== 'ok') throw new Error('expected ok')
    await initial.session.addFile(siteFile('/index.html', 16, 'text/html'))
    const created = await initial.session.commit('private', [
      EXTERNAL_VIEWER.email,
    ])
    expect(created.kind).toBe('ok')
    if (created.kind !== 'ok') throw new Error('expected ok')
    const version = await beginStaticSiteBundleVersionUploadSession(
      db,
      EXTERNAL_VIEWER,
      created.id,
    )
    expect(version.kind).toBe('ok')
    if (version.kind !== 'ok') throw new Error('expected ok')
    await version.session.addFile(siteFile('/index.html', 18, 'text/html'))
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('workspaces')
        .set({ external_posting_enabled: 0 })
        .where('id', '=', OWNER.workspaceId)
        .execute()
    }

    await expect(version.session.commitVersion()).resolves.toEqual({
      kind: 'invalid-container',
    })
    expect(storageMock.deleteArtifactsByPrefix).toHaveBeenCalledWith(
      {},
      version.session.r2Prefix,
    )
  })

  test('non-owner cannot operate on cross-workspace artifacts owned by someone else', async () => {
    await seedExternalProject(db)
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('ext.html', '<p>external</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected ok')

    await seedUser(db, 'other-user')
    const other = { id: 'other-user', workspaceId: 'ws-a' }

    const versionResult = await createVersion({
      db,
      user: other,
      shareableId: uploaded.id,
      file: htmlFile('hack.html', '<p>x</p>'),
    })
    expect(versionResult).toEqual({ kind: 'not-found' })
    expect(await getOwnedShareableSummary(db, other, uploaded.id)).toBeNull()
    expect(
      await updateShareableMetadata(db, other, uploaded.id, {
        visibility: 'workspace',
      }),
    ).toEqual({ kind: 'not-found' })
  })

  test('explicit project visibility requires final project placement, while placement-only home moves stay private', async () => {
    await seedProjectContainer(db)
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('report.html', '<p>Report</p>'),
      visibility: 'workspace',
    })
    if (uploaded.kind !== 'ok') throw new Error('expected upload')
    const before = await db
      .selectFrom('shareables')
      .selectAll()
      .where('id', '=', uploaded.id)
      .executeTakeFirstOrThrow()
    expect(
      await editShareableSettings(db, OWNER, uploaded.id, {
        visibility: 'project',
        title: 'Changed',
      }),
    ).toEqual({ kind: 'invalid-visibility' })
    expect(
      await db
        .selectFrom('shareables')
        .selectAll()
        .where('id', '=', uploaded.id)
        .executeTakeFirstOrThrow(),
    ).toEqual(before)
    expect(
      await editShareableSettings(db, OWNER, uploaded.id, {
        destination: { type: 'project', projectId: 'missing' },
        visibility: 'project',
      }),
    ).toEqual({ kind: 'invalid-destination' })
    expect(
      await editShareableSettings(db, OWNER, uploaded.id, {
        destination: { type: 'project', projectId: 'project-a' },
        visibility: 'project',
      }),
    ).toMatchObject({
      kind: 'ok',
      shareable: {
        id: uploaded.id,
        projectId: 'project-a',
        visibility: 'project',
      },
    })
    expect(
      await editShareableSettings(db, OWNER, uploaded.id, {
        destination: { type: 'inbox' },
        visibility: 'project',
      }),
    ).toEqual({ kind: 'invalid-visibility' })
    expect(
      await editShareableSettings(db, OWNER, uploaded.id, {
        destination: { type: 'inbox' },
      }),
    ).toMatchObject({
      kind: 'ok',
      shareable: { id: uploaded.id, projectId: null, visibility: 'private' },
    })
  })

  test('commits a publication-capable mixed edit in one batch', async () => {
    await seedProjectContainer(db)
    await db
      .updateTable('workspaces')
      .set({ link_sharing_enabled: 1 })
      .where('id', '=', 'ws-a')
      .execute()
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('mixed.html', '<p>mixed</p>'),
      visibility: 'private',
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected upload')
    let statements: Array<{ sql: string; params: unknown[] }> = []
    sqliteRef.beforeNextBatch = async (nextStatements) => {
      statements = nextStatements
    }

    const result = await editShareableSettings(db, OWNER, uploaded.id, {
      title: 'Published together',
      destination: { type: 'project', projectId: 'project-a' },
      visibility: 'link',
      addEmails: ['viewer@example.com'],
    })

    expect(result.kind).toBe('ok')
    expect(statements[0]?.sql).toContain(
      'insert into "link_publication_attempts"',
    )
    expect(statements.at(-1)?.sql).toContain(
      'delete from "link_publication_attempts"',
    )
    await expect(
      db
        .selectFrom('shareables')
        .select(['container_id', 'title_override', 'visibility'])
        .where('id', '=', uploaded.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({
      container_id: 'project-a',
      title_override: 'Published together',
      visibility: 'link',
    })
    await expect(
      db
        .selectFrom('link_publications')
        .select('shareable_id')
        .where('shareable_id', '=', uploaded.id)
        .executeTakeFirst(),
    ).resolves.toEqual({ shareable_id: uploaded.id })
    await expect(
      db
        .selectFrom('shareable_grants')
        .select('granted_email')
        .where('shareable_id', '=', uploaded.id)
        .execute(),
    ).resolves.toEqual([{ granted_email: 'viewer@example.com' }])
  })

  test('returns quota before grants and rolls back every mixed edit field', async () => {
    await seedProjectContainer(db)
    await db
      .insertInto('artifact_containers')
      .values({
        id: 'project-b',
        workspace_id: OWNER.workspaceId,
        kind: 'project',
        owner_user_id: null,
        created_by_id: OWNER.id,
        name: 'Project B',
        description: null,
        archived_at: null,
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()
    const now = new Date()
    await db
      .updateTable('workspaces')
      .set({ created_at: now.toISOString(), link_sharing_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('mixed-quota.html', '<p>mixed quota</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: 'project-a',
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected upload')
    await insertGrants(db, uploaded.id, numberedEmails(49))
    await db
      .insertInto('project_pins')
      .values({
        container_id: 'project-a',
        shareable_id: uploaded.id,
        pinned_by_user_id: OWNER.id,
        created_at: now.toISOString(),
      })
      .execute()
    await db
      .insertInto('link_publications')
      .values(
        Array.from({ length: 19 }, (_, index) => ({
          workspace_id: OWNER.workspaceId,
          shareable_id: `counted-${index}`,
          latest_published_at: new Date(
            now.getTime() - index * 1000,
          ).toISOString(),
        })),
      )
      .execute()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .insertInto('link_publications')
        .values({
          workspace_id: OWNER.workspaceId,
          shareable_id: 'concurrent-publication',
          latest_published_at: now.toISOString(),
        })
        .execute()
      await db
        .insertInto('shareable_grants')
        .values({
          shareable_id: uploaded.id,
          granted_email: 'concurrent@example.com',
          granted_at: now.toISOString(),
          granted_by: OWNER.id,
        })
        .execute()
    }

    const result = await editShareableSettings(db, OWNER, uploaded.id, {
      title: 'Must not commit',
      destination: { type: 'project', projectId: 'project-b' },
      visibility: 'link',
      addEmails: ['requested@example.com'],
    })

    expect(result).toMatchObject({
      kind: 'link-publish-rate-limited',
      limit: 20,
    })
    await expect(
      db
        .selectFrom('shareables')
        .select(['container_id', 'title_override', 'visibility'])
        .where('id', '=', uploaded.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({
      container_id: 'project-a',
      title_override: null,
      visibility: 'private',
    })
    await expect(
      db
        .selectFrom('events')
        .select('id')
        .where('shareable_id', '=', uploaded.id)
        .where('type', '=', 'visibility_changed')
        .execute(),
    ).resolves.toEqual([])
    await expect(
      db
        .selectFrom('project_pins')
        .select(['container_id', 'shareable_id'])
        .where('shareable_id', '=', uploaded.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({
      container_id: 'project-a',
      shareable_id: uploaded.id,
    })
    await expect(
      db
        .selectFrom('link_publications')
        .select('shareable_id')
        .where('shareable_id', '=', uploaded.id)
        .executeTakeFirst(),
    ).resolves.toBeUndefined()
    const grantEmails = await db
      .selectFrom('shareable_grants')
      .select('granted_email')
      .where('shareable_id', '=', uploaded.id)
      .execute()
    expect(grantEmails).toHaveLength(50)
    expect(grantEmails).toContainEqual({
      granted_email: 'concurrent@example.com',
    })
    expect(grantEmails).not.toContainEqual({
      granted_email: 'requested@example.com',
    })
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('returns not-found before grants when a destination-free mixed target disappears', async () => {
    await db
      .updateTable('workspaces')
      .set({ link_sharing_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('missing-mixed.html', '<p>missing</p>'),
      visibility: 'private',
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected upload')
    sqliteRef.beforeNextBatch = async () => {
      await db.deleteFrom('shareables').where('id', '=', uploaded.id).execute()
    }

    const result = await editShareableSettings(db, OWNER, uploaded.id, {
      title: 'Must not commit',
      visibility: 'link',
      addEmails: ['requested@example.com'],
    })

    expect(result).toEqual({ kind: 'not-found' })
    await expect(
      db
        .selectFrom('shareable_grants')
        .selectAll()
        .where('shareable_id', '=', uploaded.id)
        .execute(),
    ).resolves.toEqual([])
    await expect(
      db
        .selectFrom('events')
        .select('id')
        .where('shareable_id', '=', uploaded.id)
        .where('type', '=', 'visibility_changed')
        .execute(),
    ).resolves.toEqual([])
    await expect(
      db
        .selectFrom('link_publications')
        .selectAll()
        .where('shareable_id', '=', uploaded.id)
        .execute(),
    ).resolves.toEqual([])
    await expect(
      db.selectFrom('link_publication_attempts').selectAll().execute(),
    ).resolves.toEqual([])
  })

  test('preserves project pins when a mixed publication names the current destination', async () => {
    await seedProjectContainer(db)
    await db
      .updateTable('workspaces')
      .set({ link_sharing_enabled: 1 })
      .where('id', '=', 'ws-a')
      .execute()
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('pinned.html', '<p>pinned</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: 'project-a',
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected upload')
    await db
      .insertInto('project_pins')
      .values({
        container_id: 'project-a',
        shareable_id: uploaded.id,
        pinned_by_user_id: OWNER.id,
        created_at: new Date().toISOString(),
      })
      .execute()

    const result = await editShareableSettings(db, OWNER, uploaded.id, {
      title: 'Still pinned',
      destination: { type: 'project', projectId: 'project-a' },
      visibility: 'link',
    })

    expect(result.kind).toBe('ok')
    await expect(
      db
        .selectFrom('project_pins')
        .select(['container_id', 'shareable_id'])
        .where('shareable_id', '=', uploaded.id)
        .executeTakeFirst(),
    ).resolves.toEqual({
      container_id: 'project-a',
      shareable_id: uploaded.id,
    })
  })

  test('returns the pre-edit summary when the successful mixed batch reread fails', async () => {
    await db
      .updateTable('workspaces')
      .set({ link_sharing_enabled: 1 })
      .where('id', '=', 'ws-a')
      .execute()
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('summary.html', '<p>summary</p>'),
      visibility: 'private',
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected upload')
    const before = await getOwnedShareableSummary(db, OWNER, uploaded.id)
    expect(before).not.toBeNull()
    vi.spyOn(console, 'error').mockImplementationOnce(() => undefined)
    sqliteRef.afterNextBatch = () => {
      const sqlite = sqliteRef.current
      if (!sqlite) throw new Error('sqlite missing')
      Object.defineProperty(sqlite, 'prepare', {
        configurable: true,
        value: () => {
          delete (sqlite as unknown as { prepare?: unknown }).prepare
          throw new Error('summary read failed')
        },
      })
    }

    const result = await editShareableSettings(db, OWNER, uploaded.id, {
      title: 'Committed title',
      visibility: 'link',
    })

    expect(result).toEqual({ kind: 'ok', shareable: before })
    expect(console.error).toHaveBeenCalledWith(
      'shareable_edit_summary_failed',
      {
        shareableId: uploaded.id,
        err: expect.objectContaining({ message: 'summary read failed' }),
      },
    )
    await expect(
      db
        .selectFrom('shareables')
        .select(['title_override', 'visibility'])
        .where('id', '=', uploaded.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({
      title_override: 'Committed title',
      visibility: 'link',
    })
  })

  test('placement assertion preserves publication history and a concurrent link hide', async () => {
    await seedProjectContainer(db)
    await db
      .insertInto('artifact_containers')
      .values({
        id: 'project-b',
        workspace_id: OWNER.workspaceId,
        kind: 'project',
        owner_user_id: OWNER.id,
        created_by_id: OWNER.id,
        name: 'Project B',
        description: null,
        archived_at: null,
        base_visibility: 'private',
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()
    await db
      .updateTable('workspaces')
      .set({ link_sharing_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('ordinary-edits.html', '<p>ordinary</p>'),
      visibility: 'link',
      grantEmails: [],
      containerId: 'project-a',
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected upload')
    const beforePublication = await db
      .selectFrom('link_publications')
      .select('latest_published_at')
      .where('workspace_id', '=', OWNER.workspaceId)
      .where('shareable_id', '=', uploaded.id)
      .executeTakeFirstOrThrow()

    let statements: Array<{ sql: string; params: unknown[] }> = []
    sqliteRef.beforeNextBatch = async (nextStatements) => {
      statements = nextStatements
      await db
        .updateTable('shareables')
        .set({ visibility: 'private' })
        .where('id', '=', uploaded.id)
        .execute()
    }
    const result = await editShareableSettings(db, OWNER, uploaded.id, {
      title: 'Renamed while hidden',
      destination: { type: 'project', projectId: 'project-b' },
    })

    expect(result).toMatchObject({ kind: 'ok' })
    expect(
      statements.some((statement) =>
        statement.sql.includes('link_publication_attempts'),
      ),
    ).toBe(true)
    await expect(
      db
        .selectFrom('shareables')
        .select(['container_id', 'title_override', 'visibility'])
        .where('id', '=', uploaded.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({
      container_id: 'project-b',
      title_override: 'Renamed while hidden',
      visibility: 'private',
    })
    await expect(
      db
        .selectFrom('link_publications')
        .select('latest_published_at')
        .where('workspace_id', '=', OWNER.workspaceId)
        .where('shareable_id', '=', uploaded.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual(beforePublication)
    await expect(
      db
        .selectFrom('events')
        .select('id')
        .where('shareable_id', '=', uploaded.id)
        .where('type', '=', 'visibility_changed')
        .execute(),
    ).resolves.toEqual([])
  })

  test('rolls back a mixed edit when the destination is archived before its batch', async () => {
    await seedProjectContainer(db)
    await db
      .updateTable('workspaces')
      .set({ link_sharing_enabled: 1 })
      .where('id', '=', 'ws-a')
      .execute()
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('mixed.html', '<p>mixed</p>'),
      visibility: 'private',
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected upload')
    const original = await db
      .selectFrom('shareables')
      .select('container_id')
      .where('id', '=', uploaded.id)
      .executeTakeFirstOrThrow()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('artifact_containers')
        .set({ archived_at: new Date().toISOString() })
        .where('id', '=', 'project-a')
        .execute()
    }

    const result = await editShareableSettings(db, OWNER, uploaded.id, {
      title: 'Must roll back',
      destination: { type: 'project', projectId: 'project-a' },
      visibility: 'link',
      addEmails: ['viewer@example.com'],
    })

    expect(result).toEqual({ kind: 'invalid-destination' })
    await expect(
      db
        .selectFrom('shareables')
        .select(['container_id', 'title_override', 'visibility'])
        .where('id', '=', uploaded.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({
      container_id: original.container_id,
      title_override: null,
      visibility: 'private',
    })
    await expect(
      db
        .selectFrom('link_publications')
        .selectAll()
        .where('shareable_id', '=', uploaded.id)
        .execute(),
    ).resolves.toEqual([])
    await expect(
      db
        .selectFrom('shareable_grants')
        .selectAll()
        .where('shareable_id', '=', uploaded.id)
        .execute(),
    ).resolves.toEqual([])
  })

  test('active workspace members can version and rename workspace-visible artifacts but not private ones', async () => {
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('shared.html', '<p>owner</p>'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
      stableKey: null,
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') throw new Error('expected ok')

    await seedUser(db, 'collaborator')
    await seedContributor(db, 'collaborator')
    const collaborator = {
      id: 'collaborator',
      workspaceId: 'ws-a',
      email: 'collaborator@example.com',
      emailVerified: true,
      hd: null,
    }
    const versionResult = await createVersion({
      db,
      user: collaborator,
      shareableId: uploaded.id,
      file: htmlFile('shared-v2.html', '<p>collaborator</p>'),
    })
    expect(versionResult.kind).toBe('ok')
    await expect(
      updateShareableMetadata(db, collaborator, uploaded.id, {
        titleOverride: 'Shared title',
      }),
    ).resolves.toEqual({ kind: 'ok', linkExpiresAt: null })

    await expect(
      editShareableSettings(db, collaborator, uploaded.id, {
        title: 'Must not partially apply',
        visibility: 'private',
      }),
    ).resolves.toEqual({ kind: 'not-found' })
    await expect(
      db
        .selectFrom('shareables')
        .select(['title_override', 'visibility'])
        .where('id', '=', uploaded.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({
      title_override: 'Shared title',
      visibility: 'workspace',
    })

    await seedProjectShareDefault(
      db,
      'collaborator-project',
      collaborator.email,
    )
    const projectArtifact = await uploadShareable(db, OWNER, {
      file: htmlFile('project.html', '<p>project</p>'),
      visibility: 'project',
      grantEmails: [],
      containerId: 'project-a',
    })
    expect(projectArtifact.kind).toBe('ok')
    if (projectArtifact.kind !== 'ok') throw new Error('expected ok')
    await expect(
      editShareableSettings(db, collaborator, projectArtifact.id, {
        title: 'Must not partially move',
        destination: { type: 'inbox' },
      }),
    ).resolves.toEqual({ kind: 'not-found' })
    await expect(
      db
        .selectFrom('shareables')
        .select(['container_id', 'title_override', 'visibility'])
        .where('id', '=', projectArtifact.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({
      container_id: 'project-a',
      title_override: null,
      visibility: 'project',
    })

    await db
      .updateTable('shareables')
      .set({ visibility: 'private' })
      .where('id', '=', uploaded.id)
      .execute()
    await expect(
      createVersion({
        db,
        user: collaborator,
        shareableId: uploaded.id,
        file: htmlFile('blocked.html', '<p>blocked</p>'),
      }),
    ).resolves.toEqual({ kind: 'not-found' })
  })
})

describe('deleteShareable', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    const fixture = createD1BatchFixture({ sqlite: sqliteRef })
    db = fixture.db
    sqliteRef.current = fixture.sqlite
    sqliteRef.failNextBatch = false
    sqliteRef.beforeNextBatch = null
    nanoidMock.reset()
    storageMock.putArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifacts.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifactsByPrefix.mockReset().mockResolvedValue(undefined)
    await seed(db, { storageUsedBytes: 3500 })
    await seedShareableWithVersions(db, {
      shareableId: 'share1',
      versions: [
        { id: 'v1', r2Key: 'artifacts/share1/v1/index.html', sizeBytes: 1500 },
        { id: 'v2', r2Key: 'artifacts/share1/v2/index.html', sizeBytes: 2000 },
      ],
    })
  })

  afterEach(async () => {
    await db.destroy()
    sqliteRef.current = null
    sqliteRef.beforeNextBatch = null
  })

  test('commits the D1 batch first, then deletes R2 objects, and decrements storage_used_bytes', async () => {
    let rowGoneAtR2Delete: boolean | null = null
    storageMock.deleteArtifacts.mockImplementation(async () => {
      if (rowGoneAtR2Delete === null) {
        const row = await db
          .selectFrom('shareables')
          .select('id')
          .where('id', '=', 'share1')
          .executeTakeFirst()
        rowGoneAtR2Delete = row === undefined
      }
    })

    const result = await deleteShareable(db, OWNER, 'share1')

    expect(result).toEqual({ kind: 'ok' })
    expect(rowGoneAtR2Delete).toBe(true)
    expect(storageMock.deleteArtifacts).toHaveBeenCalledTimes(1)

    const workspace = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(workspace.storage_used_bytes).toBe(0)
  })

  test('returns not-found for an unknown id and skips R2 / D1 work', async () => {
    const result = await deleteShareable(db, OWNER, 'missing')

    expect(result).toEqual({ kind: 'not-found' })
    expect(storageMock.deleteArtifacts).not.toHaveBeenCalled()

    const workspace = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(workspace.storage_used_bytes).toBe(3500)
  })

  test('refuses deletion when owner access is removed before the batch', async () => {
    sqliteRef.beforeNextBatch = async () => {
      await db
        .insertInto('workspace_members')
        .values({
          workspace_id: 'ws-a',
          user_id: OWNER.id,
          role: 'member',
          status: 'removed',
          created_at: '2026-09-17T00:00:00.000Z',
          updated_at: '2026-09-17T00:00:00.000Z',
        })
        .execute()
    }

    await expect(deleteShareable(db, OWNER, 'share1')).resolves.toEqual({
      kind: 'not-found',
    })
    await expect(
      db
        .selectFrom('shareables')
        .select('id')
        .where('id', '=', 'share1')
        .executeTakeFirst(),
    ).resolves.toEqual({ id: 'share1' })
    const workspace = await db
      .selectFrom('workspaces')
      .select(['storage_used_bytes', 'storage_updated_at'])
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(workspace).toEqual({
      storage_used_bytes: 3500,
      storage_updated_at: '2026-05-22T00:00:00.000Z',
    })
    expect(await db.selectFrom('audit_events').selectAll().execute()).toEqual(
      [],
    )
    expect(storageMock.deleteArtifacts).not.toHaveBeenCalled()
  })

  test('returns delete-failed and skips cleanup when the atomic batch throws', async () => {
    sqliteRef.failNextBatch = true

    await expect(deleteShareable(db, OWNER, 'share1')).resolves.toEqual({
      kind: 'delete-failed',
    })
    await expect(
      db
        .selectFrom('shareables')
        .select('id')
        .where('id', '=', 'share1')
        .executeTakeFirst(),
    ).resolves.toEqual({ id: 'share1' })
    expect(storageMock.deleteArtifacts).not.toHaveBeenCalled()
  })

  test('refuses deletion when ownership transfers before the batch', async () => {
    await seedUser(db, 'owner-2')
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('shareables')
        .set({ owner_user_id: 'owner-2' })
        .where('id', '=', 'share1')
        .execute()
    }

    await expect(deleteShareable(db, OWNER, 'share1')).resolves.toEqual({
      kind: 'not-found',
    })
    const row = await db
      .selectFrom('shareables')
      .select('owner_user_id')
      .where('id', '=', 'share1')
      .executeTakeFirstOrThrow()
    expect(row.owner_user_id).toBe('owner-2')
    const workspace = await db
      .selectFrom('workspaces')
      .select(['storage_used_bytes', 'storage_updated_at'])
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(workspace).toEqual({
      storage_used_bytes: 3500,
      storage_updated_at: '2026-05-22T00:00:00.000Z',
    })
    expect(storageMock.deleteArtifacts).not.toHaveBeenCalled()
  })

  test('refuses deletion when a bot owner is stopped before the batch', async () => {
    await db
      .insertInto('users')
      .values({
        id: 'bot-owner',
        email: 'bot-owner@bots.artifactshare.invalid',
        email_verified: 1,
        name: 'Bot owner',
        image: null,
        created_at: '2026-09-17T00:00:00.000Z',
        updated_at: '2026-09-17T00:00:00.000Z',
        workspace_id: 'ws-a',
        locale: null,
        kind: 'bot',
      })
      .execute()
    await db
      .updateTable('shareables')
      .set({ owner_user_id: 'bot-owner' })
      .where('id', '=', 'share1')
      .execute()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('users')
        .set({ bot_stopped_at: '2026-09-17T01:00:00.000Z' })
        .where('id', '=', 'bot-owner')
        .execute()
    }

    await expect(
      deleteShareable(
        db,
        {
          id: 'bot-owner',
          email: 'bot-owner@bots.artifactshare.invalid',
          emailVerified: true,
          workspaceId: 'ws-a',
        },
        'share1',
      ),
    ).resolves.toEqual({ kind: 'not-found' })
    const workspace = await db
      .selectFrom('workspaces')
      .select(['storage_used_bytes', 'storage_updated_at'])
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(workspace).toEqual({
      storage_used_bytes: 3500,
      storage_updated_at: '2026-05-22T00:00:00.000Z',
    })
    expect(storageMock.deleteArtifacts).not.toHaveBeenCalled()
  })

  test('deletes both versions.r2_key and version_files.r2_key for a static_site bundle', async () => {
    // Seed a static_site shareable: entrypoint key in versions.r2_key plus two
    // asset keys living only in version_files. Without the fix, the asset
    // keys would never be passed to deleteArtifact.
    const containerId = await seedInboxContainer(db)
    await db
      .insertInto('shareables')
      .values({
        id: 'bundle1',
        workspace_id: 'ws-a',
        owner_user_id: 'owner-1',
        slug: null,
        name: 'index.html',
        derived_title: null,
        title_override: null,
        description: null,
        artifact_kind: 'static_site',
        visibility: 'private',
        current_version_id: 'bv1',
        view_count: 0,
        container_id: containerId,
        created_at: '2026-05-22T00:00:00.000Z',
        updated_at: '2026-05-22T00:00:00.000Z',
        last_accessed_at: null,
      })
      .execute()
    await db
      .insertInto('versions')
      .values({
        id: 'bv1',
        shareable_id: 'bundle1',
        artifact_kind: 'static_site',
        status: 'published',
        entrypoint_path: '/index.html',
        r2_key: 'ws-a/bundle1/bv1/index.html',
        size_bytes: 300,
        sha256: 'sha-bundle',
        created_by_id: 'owner-1',
        created_at: '2026-05-22T00:00:00.000Z',
        published_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()
    await db
      .insertInto('version_files')
      .values([
        {
          id: 'vf-index',
          version_id: 'bv1',
          path: '/index.html',
          r2_key: 'ws-a/bundle1/bv1/index.html',
          mime_type: 'text/html; charset=utf-8',
          size_bytes: 100,
          sha256: 'sha-i',
          scan_flags: null,
          created_at: '2026-05-22T00:00:00.000Z',
        },
        {
          id: 'vf-css',
          version_id: 'bv1',
          path: '/style.css',
          r2_key: 'ws-a/bundle1/bv1/style.css',
          mime_type: 'text/css; charset=utf-8',
          size_bytes: 100,
          sha256: 'sha-c',
          scan_flags: null,
          created_at: '2026-05-22T00:00:00.000Z',
        },
        {
          id: 'vf-js',
          version_id: 'bv1',
          path: '/app.js',
          r2_key: 'ws-a/bundle1/bv1/app.js',
          mime_type: 'text/javascript; charset=utf-8',
          size_bytes: 100,
          sha256: 'sha-j',
          scan_flags: null,
          created_at: '2026-05-22T00:00:00.000Z',
        },
      ])
      .execute()

    const result = await deleteShareable(db, OWNER, 'bundle1')

    expect(result).toEqual({ kind: 'ok' })
    const deletedKeys = storageMock.deleteArtifacts.mock.calls.flatMap(
      (call) => call[1],
    )
    expect(deletedKeys.sort()).toEqual([
      'ws-a/bundle1/bv1/app.js',
      'ws-a/bundle1/bv1/index.html',
      'ws-a/bundle1/bv1/style.css',
    ])
  })

  test('R2 delete failures are tolerated (best-effort, logged) and D1 still removes the row', async () => {
    storageMock.deleteArtifacts.mockImplementation(
      async (_bucket, keys: string[]) => {
        if (keys.some((key) => key.includes('/v1/'))) throw new Error('R2 down')
      },
    )
    const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {})

    const result = await deleteShareable(db, OWNER, 'share1')

    expect(result).toEqual({ kind: 'ok' })
    expect(errSpy).toHaveBeenCalled()

    const remaining = await db
      .selectFrom('shareables')
      .select('id')
      .where('id', '=', 'share1')
      .executeTakeFirst()
    expect(remaining).toBeUndefined()

    errSpy.mockRestore()
  })

  test('owner deletes their own cross-workspace external posting and records the event', async () => {
    await seedExternalProject(db)
    const body = '<p>external delete</p>'
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('ext-delete.html', body),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') return

    const result = await deleteShareable(db, OWNER, uploaded.id)

    expect(result).toEqual({ kind: 'ok' })

    const projectWs = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    expect(projectWs.storage_used_bytes).toBe(0)
    const posterWs = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', OWNER.workspaceId)
      .executeTakeFirstOrThrow()
    expect(posterWs.storage_used_bytes).toBe(3500)

    const events = await db.selectFrom('audit_events').selectAll().execute()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      workspace_id: EXT_WS,
      actor_user_id: OWNER.id,
      action: 'artifact.delete',
      subject_type: 'shareable',
      subject_id: uploaded.id,
    })
    expect(JSON.parse(events[0]!.detail!)).toEqual({
      name: 'ext-delete.html',
      project_container_id: EXT_PROJECT,
      owner_user_id: OWNER.id,
    })
  })

  test('inbox shareable deletion does not record a delete event', async () => {
    const result = await deleteShareable(db, OWNER, 'share1')

    expect(result).toEqual({ kind: 'ok' })
    const events = await db.selectFrom('audit_events').select('id').execute()
    expect(events).toHaveLength(0)
  })

  test('cross-workspace manager deletes another poster project-visible shareable', async () => {
    await seedExternalProject(db, {
      posterEmail: OWNER.email,
      role: 'manager',
    })
    await seedProjectShareableWithVersions(db, {
      shareableId: 'poster-share',
      ownerUserId: 'ext-admin-1',
      visibility: 'project',
      storageUsedBytes: 1200,
    })

    const result = await deleteShareableAllowingProjectManager(
      db,
      OWNER,
      'poster-share',
    )

    expect(result).toEqual({ kind: 'ok' })
    expect(storageMock.deleteArtifacts).toHaveBeenCalledWith(
      expect.anything(),
      [`${EXT_WS}/poster-share/v1/poster.html`],
    )
    const remaining = await db
      .selectFrom('shareables')
      .select('id')
      .where('id', '=', 'poster-share')
      .executeTakeFirst()
    expect(remaining).toBeUndefined()

    const projectWs = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    expect(projectWs.storage_used_bytes).toBe(0)

    const events = await db.selectFrom('audit_events').selectAll().execute()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      actor_user_id: OWNER.id,
      action: 'artifact.delete',
      subject_type: 'shareable',
      subject_id: 'poster-share',
      workspace_id: EXT_WS,
    })
    expect(JSON.parse(events[0]!.detail!)).toMatchObject({
      owner_user_id: 'ext-admin-1',
      project_container_id: EXT_PROJECT,
    })
  })

  test('a creator whose home workspace is another one cannot delete another poster file', async () => {
    await seedExternalProject(db, {
      posterEmail: OWNER.email,
      role: 'viewer',
    })
    await db
      .updateTable('artifact_containers')
      .set({ created_by_id: OWNER.id })
      .where('id', '=', EXT_PROJECT)
      .execute()
    await seedProjectShareableWithVersions(db, {
      shareableId: 'creator-outside-share',
      ownerUserId: 'ext-admin-1',
      visibility: 'project',
      storageUsedBytes: 1200,
    })

    const result = await deleteShareableAllowingProjectManager(
      db,
      OWNER,
      'creator-outside-share',
    )

    expect(result).toEqual({ kind: 'not-found' })
    await expect(
      db
        .selectFrom('shareables')
        .select('id')
        .where('id', '=', 'creator-outside-share')
        .executeTakeFirst(),
    ).resolves.toEqual({ id: 'creator-outside-share' })
  })

  test('manager deletion is refused when the manager grant is removed before the batch', async () => {
    await seedExternalProject(db, {
      posterEmail: OWNER.email,
      role: 'manager',
    })
    await seedProjectShareableWithVersions(db, {
      shareableId: 'manager-race-share',
      ownerUserId: 'ext-admin-1',
      visibility: 'project',
      storageUsedBytes: 1200,
    })
    sqliteRef.beforeNextBatch = async () => {
      await db
        .deleteFrom('project_share_defaults')
        .where('project_container_id', '=', EXT_PROJECT)
        .where('email', '=', OWNER.email)
        .execute()
    }

    const result = await deleteShareableAllowingProjectManager(
      db,
      OWNER,
      'manager-race-share',
    )

    expect(result).toEqual({ kind: 'not-found' })
    await expect(
      db
        .selectFrom('shareables')
        .select('id')
        .where('id', '=', 'manager-race-share')
        .executeTakeFirst(),
    ).resolves.toEqual({ id: 'manager-race-share' })
    const workspace = await db
      .selectFrom('workspaces')
      .select(['storage_used_bytes', 'storage_updated_at'])
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    expect(workspace.storage_used_bytes).toBe(1200)
    expect(await db.selectFrom('audit_events').selectAll().execute()).toEqual(
      [],
    )
    expect(storageMock.deleteArtifacts).not.toHaveBeenCalled()
  })

  test('manager deletion is refused when an individual grant is removed before the batch', async () => {
    await seedExternalProject(db, {
      posterEmail: OWNER.email,
      role: 'manager',
    })
    await seedProjectShareableWithVersions(db, {
      shareableId: 'manager-private-race',
      ownerUserId: 'ext-admin-1',
      visibility: 'private',
      storageUsedBytes: 1200,
    })
    await db
      .insertInto('shareable_grants')
      .values({
        shareable_id: 'manager-private-race',
        granted_email: OWNER.email,
        granted_at: '2026-09-17T00:00:00.000Z',
        granted_by: 'ext-admin-1',
      })
      .execute()
    sqliteRef.beforeNextBatch = async () => {
      await db
        .deleteFrom('shareable_grants')
        .where('shareable_id', '=', 'manager-private-race')
        .where('granted_email', '=', OWNER.email)
        .execute()
    }

    await expect(
      deleteShareableAllowingProjectManager(db, OWNER, 'manager-private-race'),
    ).resolves.toEqual({ kind: 'not-found' })
    await expect(
      db
        .selectFrom('shareables')
        .select('id')
        .where('id', '=', 'manager-private-race')
        .executeTakeFirst(),
    ).resolves.toEqual({ id: 'manager-private-race' })
    expect(storageMock.deleteArtifacts).not.toHaveBeenCalled()
  })

  test('manager deletion is refused when project visibility is lost before the batch', async () => {
    await seedExternalProject(db, {
      posterEmail: OWNER.email,
      role: 'manager',
    })
    await seedProjectShareableWithVersions(db, {
      shareableId: 'manager-visibility-race',
      ownerUserId: 'ext-admin-1',
      visibility: 'project',
      storageUsedBytes: 1200,
    })
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('shareables')
        .set({ visibility: 'private' })
        .where('id', '=', 'manager-visibility-race')
        .execute()
    }

    await expect(
      deleteShareableAllowingProjectManager(
        db,
        OWNER,
        'manager-visibility-race',
      ),
    ).resolves.toEqual({ kind: 'not-found' })
    await expect(
      db
        .selectFrom('shareables')
        .select(['id', 'visibility'])
        .where('id', '=', 'manager-visibility-race')
        .executeTakeFirst(),
    ).resolves.toEqual({
      id: 'manager-visibility-race',
      visibility: 'private',
    })
    expect(storageMock.deleteArtifacts).not.toHaveBeenCalled()
  })

  test('manager cannot delete another poster private shareable', async () => {
    await seedExternalProject(db, {
      posterEmail: OWNER.email,
      role: 'manager',
    })
    await seedProjectShareableWithVersions(db, {
      shareableId: 'private-poster',
      ownerUserId: 'ext-admin-1',
      visibility: 'private',
      storageUsedBytes: 1200,
    })

    const result = await deleteShareableAllowingProjectManager(
      db,
      OWNER,
      'private-poster',
    )

    expect(result).toEqual({ kind: 'not-found' })
    const remaining = await db
      .selectFrom('shareables')
      .select('id')
      .where('id', '=', 'private-poster')
      .executeTakeFirst()
    expect(remaining?.id).toBe('private-poster')
    const events = await db.selectFrom('audit_events').select('id').execute()
    expect(events).toHaveLength(0)
    const projectWs = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    expect(projectWs.storage_used_bytes).toBe(1200)
  })

  test('manager deletion is rejected when external posting is disabled', async () => {
    await seedExternalProject(db, {
      posterEmail: OWNER.email,
      role: 'manager',
      plan: 'team',
      externalPostingEnabled: false,
    })
    await seedProjectShareableWithVersions(db, {
      shareableId: 'flag-off-share',
      ownerUserId: 'ext-admin-1',
      visibility: 'project',
      storageUsedBytes: 1200,
    })

    const result = await deleteShareableAllowingProjectManager(
      db,
      OWNER,
      'flag-off-share',
    )

    expect(result).toEqual({ kind: 'not-found' })
    const remaining = await db
      .selectFrom('shareables')
      .select('id')
      .where('id', '=', 'flag-off-share')
      .executeTakeFirst()
    expect(remaining?.id).toBe('flag-off-share')
  })

  test('neither owner nor manager can delete a project shareable', async () => {
    await seedExternalProject(db, { role: 'viewer', posterEmail: OWNER.email })
    await seedProjectShareableWithVersions(db, {
      shareableId: 'viewer-blocked',
      ownerUserId: 'ext-admin-1',
      visibility: 'project',
      storageUsedBytes: 1200,
    })

    const result = await deleteShareableAllowingProjectManager(
      db,
      OWNER,
      'viewer-blocked',
    )

    expect(result).toEqual({ kind: 'not-found' })
    const remaining = await db
      .selectFrom('shareables')
      .select('id')
      .where('id', '=', 'viewer-blocked')
      .executeTakeFirst()
    expect(remaining?.id).toBe('viewer-blocked')
  })

  test('concurrent delete is refused without duplicate audit or R2 cleanup', async () => {
    await seedExternalProject(db)
    const body = '<p>concurrent delete</p>'
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('concurrent-delete.html', body),
      visibility: 'private',
      grantEmails: [],
      containerId: EXT_PROJECT,
      stableKey: null,
    })
    expect(uploaded.kind).toBe('ok')
    if (uploaded.kind !== 'ok') return

    const storageBefore = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()

    sqliteRef.beforeNextBatch = async () => {
      await db.deleteFrom('shareables').where('id', '=', uploaded.id).execute()
    }

    const result = await deleteShareable(db, OWNER, uploaded.id)

    expect(result).toEqual({ kind: 'not-found' })
    expect(storageMock.deleteArtifacts).not.toHaveBeenCalled()

    const events = await db.selectFrom('audit_events').select('id').execute()
    expect(events).toHaveLength(0)

    const storageAfter = await db
      .selectFrom('workspaces')
      .select('storage_used_bytes')
      .where('id', '=', EXT_WS)
      .executeTakeFirstOrThrow()
    expect(storageAfter.storage_used_bytes).toBe(
      storageBefore.storage_used_bytes,
    )
  })

  test('manager can delete a privately shared shareable', async () => {
    await seedExternalProject(db, {
      posterEmail: OWNER.email,
      role: 'manager',
    })
    await seedProjectShareableWithVersions(db, {
      shareableId: 'granted-private',
      ownerUserId: 'ext-admin-1',
      visibility: 'private',
      storageUsedBytes: 1200,
    })
    await db
      .insertInto('shareable_grants')
      .values({
        shareable_id: 'granted-private',
        granted_email: OWNER.email,
        granted_at: '2026-05-22T00:00:00.000Z',
        granted_by: 'ext-admin-1',
      })
      .execute()

    const result = await deleteShareableAllowingProjectManager(
      db,
      OWNER,
      'granted-private',
    )

    expect(result).toEqual({ kind: 'ok' })
    const remaining = await db
      .selectFrom('shareables')
      .select('id')
      .where('id', '=', 'granted-private')
      .executeTakeFirst()
    expect(remaining).toBeUndefined()

    const events = await db.selectFrom('audit_events').selectAll().execute()
    expect(events).toHaveLength(1)
    expect(events[0]).toMatchObject({
      actor_user_id: OWNER.id,
      action: 'artifact.delete',
      subject_type: 'shareable',
      subject_id: 'granted-private',
    })
    expect(JSON.parse(events[0]!.detail!)).toMatchObject({
      owner_user_id: 'ext-admin-1',
    })
  })

  test('manager cannot delete another poster shareable through the owner-only path', async () => {
    await seedExternalProject(db, {
      posterEmail: OWNER.email,
      role: 'manager',
    })
    await seedProjectShareableWithVersions(db, {
      shareableId: 'opt-in-required',
      ownerUserId: 'ext-admin-1',
      visibility: 'project',
      storageUsedBytes: 1200,
    })

    const result = await deleteShareable(db, OWNER, 'opt-in-required')

    expect(result).toEqual({ kind: 'not-found' })
    const remaining = await db
      .selectFrom('shareables')
      .select('id')
      .where('id', '=', 'opt-in-required')
      .executeTakeFirst()
    expect(remaining?.id).toBe('opt-in-required')
    expect(storageMock.deleteArtifacts).not.toHaveBeenCalled()
    const events = await db.selectFrom('audit_events').select('id').execute()
    expect(events).toHaveLength(0)
  })
})

describe('stable keys (publish --key)', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    const fixture = createD1BatchFixture({ sqlite: sqliteRef })
    db = fixture.db
    sqliteRef.current = fixture.sqlite
    sqliteRef.failNextBatch = false
    sqliteRef.beforeNextBatch = null
    nanoidMock.reset()
    storageMock.putArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifacts.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifactsByPrefix.mockReset().mockResolvedValue(undefined)
    await seed(db)
    await seedProjectContainer(db)
  })

  afterEach(async () => {
    await db.destroy()
    sqliteRef.current = null
    sqliteRef.beforeNextBatch = null
  })

  async function keyRows() {
    return await db
      .selectFrom('artifact_keys')
      .selectAll()
      .orderBy('created_at')
      .execute()
  }

  test('uploadShareable with a stable key inserts the key row alongside the shareable', async () => {
    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('report.html', '<p>v1</p>'),
      visibility: 'project',
      grantEmails: [],
      containerId: 'project-a',
      stableKey: 'pr-482',
    })

    expect(result.kind).toBe('ok')
    const rows = await keyRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      workspace_id: 'ws-a',
      owner_user_id: OWNER.id,
      container_id: 'project-a',
      stable_key: 'pr-482',
      shareable_id: result.kind === 'ok' ? result.id : '',
    })
  })

  test('紐付けありプロジェクトへの uploadShareable が Slack 通知 outbox に enqueue する', async () => {
    await seedSlackChannel(db, 'project-a')

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('slack-notified.html', '<p>notified</p>'),
      visibility: 'project',
      grantEmails: [],
      containerId: 'project-a',
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return

    const rows = await db
      .selectFrom('slack_notification_outbox')
      .selectAll()
      .where('shareable_id', '=', result.id)
      .execute()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      container_id: 'project-a',
      shareable_id: result.id,
    })
  })

  test('uploadShareable の options.slackNotify=false は Slack 通知 outbox に enqueue しない', async () => {
    await seedSlackChannel(db, 'project-a')

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('slack-not-disabled.html', '<p>not notified</p>'),
      visibility: 'project',
      grantEmails: [],
      containerId: 'project-a',
      stableKey: null,
      slackNotify: false,
    })

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return

    const rows = await db
      .selectFrom('slack_notification_outbox')
      .selectAll()
      .where('shareable_id', '=', result.id)
      .execute()
    expect(rows).toHaveLength(0)
  })

  test('失効中の Slack 紐付けでは投稿を成功させて outbox を抑止する', async () => {
    await seedSlackChannel(db, 'project-a')
    await db
      .updateTable('container_slack_channels')
      .set({
        last_error_at: '2026-08-16T00:00:00.000Z',
        last_error_status: 404,
      })
      .where('container_id', '=', 'project-a')
      .execute()

    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('slack-expired.html', '<p>saved</p>'),
      visibility: 'project',
      grantEmails: [],
      containerId: 'project-a',
    })

    expect(result).toMatchObject({
      kind: 'ok',
      slackNotificationSuppressed: true,
    })
    const rows = await db
      .selectFrom('slack_notification_outbox')
      .selectAll()
      .execute()
    expect(rows).toHaveLength(0)
  })

  test('resolveArtifactKey resolves create, then update, scoped to the destination', async () => {
    const first = await resolveArtifactKey(
      db,
      OWNER,
      'project-a',
      'pr-482',
      'single_file',
    )
    expect(first).toEqual({ kind: 'create', containerId: 'project-a' })

    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('report.html', '<p>v1</p>'),
      visibility: 'project',
      grantEmails: [],
      containerId: 'project-a',
      stableKey: 'pr-482',
    })
    expect(uploaded.kind).toBe('ok')

    const second = await resolveArtifactKey(
      db,
      OWNER,
      'project-a',
      'pr-482',
      'single_file',
    )
    expect(second.kind).toBe('update')
    if (second.kind === 'update' && uploaded.kind === 'ok') {
      expect(second.shareableId).toBe(uploaded.id)
      expect(second.artifactKind).toBe('html_page')
    }

    // Same key in a different destination (the owner's inbox) is independent.
    const inbox = await resolveArtifactKey(
      db,
      OWNER,
      null,
      'pr-482',
      'single_file',
    )
    expect(inbox.kind).toBe('create')
  })

  test('resolveArtifactKey fails on kind mismatch and on a moved shareable', async () => {
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('report.html', '<p>v1</p>'),
      visibility: 'project',
      grantEmails: [],
      containerId: 'project-a',
      stableKey: 'pr-482',
    })
    expect(uploaded.kind).toBe('ok')

    const mismatch = await resolveArtifactKey(
      db,
      OWNER,
      'project-a',
      'pr-482',
      'static_site',
    )
    expect(mismatch).toEqual({ kind: 'key-kind-mismatch' })

    const inboxId = await seedInboxContainer(db)
    await db
      .updateTable('shareables')
      .set({ container_id: inboxId })
      .where('id', '=', uploaded.kind === 'ok' ? uploaded.id : '')
      .execute()

    const moved = await resolveArtifactKey(
      db,
      OWNER,
      'project-a',
      'pr-482',
      'single_file',
    )
    expect(moved).toEqual({ kind: 'key-target-moved' })
  })

  test('uploadShareable returns key-conflict and rolls back when the key already exists', async () => {
    const first = await uploadShareable(db, OWNER, {
      file: htmlFile('report.html', '<p>v1</p>'),
      visibility: 'project',
      grantEmails: [],
      containerId: 'project-a',
      stableKey: 'pr-482',
    })
    expect(first.kind).toBe('ok')

    const second = await uploadShareable(db, OWNER, {
      file: htmlFile('report.html', '<p>v2</p>'),
      visibility: 'project',
      grantEmails: [],
      containerId: 'project-a',
      stableKey: 'pr-482',
    })
    expect(second).toEqual({ kind: 'key-conflict' })

    const shareables = await db.selectFrom('shareables').select('id').execute()
    expect(shareables).toHaveLength(1)
    expect(await keyRows()).toHaveLength(1)
  })

  test('createVersion with touchArtifactKeyId bumps the key row updated_at', async () => {
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('report.html', '<p>v1</p>'),
      visibility: 'project',
      grantEmails: [],
      containerId: 'project-a',
      stableKey: 'pr-482',
    })
    expect(uploaded.kind).toBe('ok')
    const [keyRow] = await keyRows()
    await db
      .updateTable('artifact_keys')
      .set({ updated_at: '2000-01-01T00:00:00.000Z' })
      .where('id', '=', keyRow.id)
      .execute()

    const updated = await createVersion({
      db,
      user: OWNER,
      shareableId: uploaded.kind === 'ok' ? uploaded.id : '',
      file: htmlFile('report.html', '<p>v2</p>'),
      touchArtifactKeyId: keyRow.id,
    })
    expect(updated.kind).toBe('ok')

    const [touched] = await keyRows()
    expect(touched.updated_at > '2000-01-01T00:00:00.000Z').toBe(true)
  })

  test('static site create with a stable key inserts the key row on commit', async () => {
    const begun = await beginStaticSiteBundleUploadSession(
      db,
      OWNER,
      'project-a',
      'site-key',
    )
    expect(begun.kind).toBe('ok')
    if (begun.kind !== 'ok') return
    expect(
      (await begun.session.addFile(siteTextFile('index.html', '<p>hi</p>')))
        .kind,
    ).toBe('ok')

    const committed = await begun.session.commit('project')
    expect(committed.kind).toBe('ok')

    const rows = await keyRows()
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      container_id: 'project-a',
      stable_key: 'site-key',
    })
  })

  test('deleting the shareable cascades the key away so it can be reused', async () => {
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('report.html', '<p>v1</p>'),
      visibility: 'project',
      grantEmails: [],
      containerId: 'project-a',
      stableKey: 'pr-482',
    })
    expect(uploaded.kind).toBe('ok')

    const removed = await deleteShareable(
      db,
      OWNER,
      uploaded.kind === 'ok' ? uploaded.id : '',
    )
    expect(removed.kind).toBe('ok')
    expect(await keyRows()).toHaveLength(0)
  })

  test('resolveArtifactKey returns key-target-moved when user workspace differs from shareable workspace', async () => {
    const uploaded = await uploadShareable(db, OWNER, {
      file: htmlFile('report.html', '<p>v1</p>'),
      visibility: 'project',
      grantEmails: [],
      containerId: 'project-a',
      stableKey: 'pr-482',
    })
    expect(uploaded.kind).toBe('ok')

    await db
      .insertInto('workspaces')
      .values({
        id: 'ws-other',
        hd: null,
        name: 'Other workspace',
        created_at: '2026-05-22T00:00:00.000Z',
        plan: 'free',
        storage_quota_bytes: 104857600,
        storage_used_bytes: 0,
        storage_updated_at: '2026-05-22T00:00:00.000Z',
      })
      .execute()
    await db
      .updateTable('shareables')
      .set({ workspace_id: 'ws-other' })
      .where('id', '=', uploaded.kind === 'ok' ? uploaded.id : '')
      .execute()

    const resolution = await resolveArtifactKey(
      db,
      OWNER,
      'project-a',
      'pr-482',
      'single_file',
    )
    expect(resolution).toEqual({ kind: 'key-target-moved' })
  })

  test('normalizeArtifactKey trims and bounds the key', () => {
    expect(normalizeArtifactKey('  pr-482  ')).toBe('pr-482')
    expect(normalizeArtifactKey('   ')).toBeNull()
    expect(normalizeArtifactKey('k'.repeat(129))).toBeNull()
    expect(normalizeArtifactKey('k'.repeat(128))).toBe('k'.repeat(128))
  })
})

describe('member removal credential blocking', () => {
  const TEAM_WS = 'ws-team'
  const TEAM_PROJECT = 'team-project'
  const TEAM_ADMIN_ID = 'admin-1'
  const REMOVED_MEMBER_ID = 'member-2'

  const TEAM_ADMIN: SessionUser = {
    id: TEAM_ADMIN_ID,
    email: 'admin-1@example.com',
    emailVerified: true,
    name: 'Admin',
    image: null,
    workspaceId: TEAM_WS,
    hd: 'example.com',
    msTenantId: null,
    kind: 'human' as const,
    locale: null,
  }

  let db: Kysely<DB>

  beforeEach(async () => {
    const fixture = createD1BatchFixture({ sqlite: sqliteRef })
    db = fixture.db
    sqliteRef.current = fixture.sqlite
    sqliteRef.failNextBatch = false
    sqliteRef.beforeNextBatch = null
    nanoidMock.reset()
    nanoidMock.push(
      '0123456789abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ',
      'shareable1',
      'version1',
      'version2',
      'shareable2',
      'version3',
      'version4',
    )
    storageMock.putArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifacts.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifactsByPrefix.mockReset().mockResolvedValue(undefined)
    await seedTeamWorkspaceForRemoval(db)
  })

  afterEach(async () => {
    await db.destroy()
    sqliteRef.current = null
    sqliteRef.beforeNextBatch = null
  })

  async function seedTeamWorkspaceForRemoval(fixtureDb: Kysely<DB>) {
    const now = '2026-05-22T00:00:00.000Z'
    await fixtureDb
      .insertInto('workspaces')
      .values({
        id: TEAM_WS,
        hd: 'example.com',
        name: 'Team workspace',
        created_at: now,
        plan: 'team',
        storage_quota_bytes: 53687091200,
        storage_used_bytes: 0,
        storage_updated_at: now,
      })
      .execute()

    for (const [userId, role] of [
      [TEAM_ADMIN_ID, 'admin'],
      [REMOVED_MEMBER_ID, 'member'],
    ] as const) {
      await fixtureDb
        .insertInto('users')
        .values({
          id: userId,
          email: `${userId}@example.com`,
          email_verified: 1,
          name: userId,
          image: null,
          created_at: now,
          updated_at: now,
          workspace_id: TEAM_WS,
          locale: null,
        })
        .execute()
      await fixtureDb
        .insertInto('workspace_members')
        .values({
          workspace_id: TEAM_WS,
          user_id: userId,
          role,
          status: 'active',
          first_contributed_at: role === 'member' ? now : null,
          last_contributed_at: role === 'member' ? now : null,
          pending_uploads: 0,
          created_at: now,
          updated_at: now,
        })
        .execute()
    }

    await fixtureDb
      .insertInto('artifact_containers')
      .values({
        id: TEAM_PROJECT,
        workspace_id: TEAM_WS,
        kind: 'project',
        owner_user_id: null,
        created_by_id: TEAM_ADMIN_ID,
        name: 'Team project',
        description: null,
        archived_at: null,
        created_at: now,
        updated_at: now,
      })
      .execute()
  }

  function removedMemberUser(workspaceId: string): SessionUser {
    return {
      id: REMOVED_MEMBER_ID,
      email: 'member-2@example.com',
      emailVerified: true,
      name: 'Member 2',
      image: null,
      workspaceId,
      hd: 'example.com',
      msTenantId: null,
      kind: 'human' as const,
      locale: null,
    }
  }

  async function removeMember() {
    const result = await removeWorkspaceMember(
      db,
      { id: TEAM_ADMIN_ID, workspaceId: TEAM_WS },
      REMOVED_MEMBER_ID,
    )
    expect(result).toEqual({ kind: 'ok' })
    return (
      await db
        .selectFrom('users')
        .select('workspace_id')
        .where('id', '=', REMOVED_MEMBER_ID)
        .executeTakeFirstOrThrow()
    ).workspace_id
  }

  async function uploadMemberArtifact(stableKey: string | null = null) {
    const uploaded = await uploadShareable(db, removedMemberUser(TEAM_WS), {
      file: htmlFile('member-report.html', '<p>member artifact</p>'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: TEAM_PROJECT,
      stableKey: stableKey,
    })
    expect(uploaded.kind).toBe('ok')
    return uploaded
  }

  test('API token issued before member removal no longer resolves', async () => {
    const created = await createApiToken(db, REMOVED_MEMBER_ID, 'CI deploy')
    expect(await findUserByApiToken(db, created.token)).toMatchObject({
      workspace_id: TEAM_WS,
    })

    await removeMember()

    expect(await findUserByApiToken(db, created.token)).toBeNull()
  })

  test('removed member cannot list or post to the old workspace project via API paths', async () => {
    const uploaded = await uploadMemberArtifact()
    if (uploaded.kind !== 'ok') throw new Error('expected ok')
    const personalWorkspaceId = await removeMember()
    const removedUser = removedMemberUser(personalWorkspaceId)

    await expect(
      listCliArtifacts(db, removedUser, {
        baseUrl: 'https://artifactshare.test',
        projectId: TEAM_PROJECT,
      }),
    ).resolves.toEqual({ kind: 'invalid-project' })

    await expect(
      resolveUploadContainer(
        db,
        removedUser,
        TEAM_PROJECT,
        '2026-05-22T00:00:00.000Z',
      ),
    ).resolves.toEqual({ kind: 'invalid-container' })
  })

  test('artifact key version update is rejected after member removal', async () => {
    const uploaded = await uploadMemberArtifact('pr-482')
    if (uploaded.kind !== 'ok') throw new Error('expected ok')
    const personalWorkspaceId = await removeMember()
    const removedUser = removedMemberUser(personalWorkspaceId)

    const resolution = await resolveArtifactKey(
      db,
      removedUser,
      TEAM_PROJECT,
      'pr-482',
      'single_file',
    )
    expect(resolution).toEqual({ kind: 'invalid-container' })

    storageMock.putArtifact.mockClear()
    const updated = await createVersion({
      db,
      user: removedUser,
      shareableId: uploaded.id,
      file: htmlFile('member-report.html', '<p>blocked update</p>'),
    })
    expect(updated).toEqual({ kind: 'not-found' })
    expect(storageMock.putArtifact).not.toHaveBeenCalled()
  })

  test.each(['single_file', 'static_site'] as const)(
    'removed owner can write a %s version through an independent explicit grant',
    async (kind) => {
      await db
        .updateTable('workspaces')
        .set({ external_posting_enabled: 1 })
        .where('id', '=', TEAM_WS)
        .execute()
      const member = removedMemberUser(TEAM_WS)
      let artifactId: string
      if (kind === 'single_file') {
        const uploaded = await uploadMemberArtifact()
        if (uploaded.kind !== 'ok') throw new Error('expected upload')
        artifactId = uploaded.id
      } else {
        const begun = await beginStaticSiteBundleUploadSession(
          db,
          member,
          TEAM_PROJECT,
          null,
        )
        if (begun.kind !== 'ok') throw new Error('expected session')
        await begun.session.addFile(siteFile('/index.html', 16, 'text/html'))
        const uploaded = await begun.session.commit('workspace')
        if (uploaded.kind !== 'ok') throw new Error('expected upload')
        artifactId = uploaded.id
      }
      const removedUser = removedMemberUser(await removeMember())
      const writeVersion = async () => {
        if (kind === 'single_file')
          return createVersion({
            db,
            user: removedUser,
            shareableId: artifactId,
            file: htmlFile('member-report.html', '<p>updated</p>'),
          })
        const begun = await beginStaticSiteBundleVersionUploadSession(
          db,
          removedUser,
          artifactId,
        )
        if (begun.kind !== 'ok') return begun
        await begun.session.addFile(siteFile('/index.html', 16, 'text/html'))
        return begun.session.commitVersion()
      }
      await expect(writeVersion()).resolves.toEqual({ kind: 'not-found' })
      await db
        .insertInto('shareable_grants')
        .values({
          shareable_id: artifactId,
          granted_email: removedUser.email,
          granted_by: TEAM_ADMIN_ID,
          granted_at: '2026-09-02T00:00:00.000Z',
        })
        .execute()
      await expect(
        canUpdateShareableVersion(db, removedUser, artifactId),
      ).resolves.toBe(true)
      const updated = await writeVersion()
      expect(updated.kind).toBe('ok')
      if (updated.kind !== 'ok') throw new Error('expected version')
      await expect(
        db
          .selectFrom('shareables')
          .select('current_version_id')
          .where('id', '=', artifactId)
          .executeTakeFirstOrThrow(),
      ).resolves.toEqual({ current_version_id: updated.versionId })
      await db
        .deleteFrom('shareable_grants')
        .where('shareable_id', '=', artifactId)
        .execute()
      await expect(writeVersion()).resolves.toEqual({ kind: 'not-found' })
    },
  )

  test('removed owner loses owner-scoped reads and management while the artifact remains', async () => {
    const uploaded = await uploadMemberArtifact()
    if (uploaded.kind !== 'ok') throw new Error('expected ok')
    const personalWorkspaceId = await removeMember()
    const removedUser = removedMemberUser(personalWorkspaceId)

    await expect(listOwnedShareables(db, removedUser)).resolves.toEqual([])
    await expect(
      getOwnedShareableSummary(db, removedUser, uploaded.id),
    ).resolves.toBeNull()
    await expect(
      listOwnedArtifactVersions(db, removedUser, uploaded.id),
    ).resolves.toBeNull()
    await expect(listGrants(db, removedUser, uploaded.id)).resolves.toEqual({
      kind: 'not-found',
    })
    await expect(
      updateShareableMetadata(db, removedUser, uploaded.id, {
        titleOverride: 'blocked',
      }),
    ).resolves.toEqual({ kind: 'not-found' })
    await expect(
      listMoveDestinations(db, removedUser, uploaded.id),
    ).resolves.toEqual({ kind: 'not-found' })
    await expect(
      moveShareableContainer(db, removedUser, uploaded.id, { type: 'inbox' }),
    ).resolves.toEqual({ kind: 'not-found' })
    await expect(
      deleteShareable(db, removedUser, uploaded.id),
    ).resolves.toEqual({ kind: 'not-found' })
    await expect(
      editShareableSettings(db, removedUser, uploaded.id, {
        title: 'blocked',
      }),
    ).resolves.toEqual({ kind: 'not-found' })
    await expect(
      db
        .selectFrom('shareables')
        .select(['id', 'owner_user_id', 'workspace_id'])
        .where('id', '=', uploaded.id)
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({
      id: uploaded.id,
      owner_user_id: REMOVED_MEMBER_ID,
      workspace_id: TEAM_WS,
    })
  })

  test('removing a slot-consuming member frees contributor capacity', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'free', storage_quota_bytes: 104857600 })
      .where('id', '=', TEAM_WS)
      .execute()

    const now = '2026-05-22T00:00:00.000Z'
    for (const id of ['slot-2', 'slot-3', 'slot-4']) {
      await db
        .insertInto('users')
        .values({
          id,
          email: `${id}@example.com`,
          email_verified: 1,
          name: id,
          image: null,
          created_at: now,
          updated_at: now,
          workspace_id: TEAM_WS,
          locale: null,
        })
        .execute()
      if (id !== 'slot-4') {
        await db
          .insertInto('workspace_members')
          .values({
            workspace_id: TEAM_WS,
            user_id: id,
            role: 'member',
            status: 'active',
            first_contributed_at: now,
            last_contributed_at: now,
            pending_uploads: 0,
            created_at: now,
            updated_at: now,
          })
          .execute()
      }
    }

    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: TEAM_WS,
        user_id: 'slot-4',
        role: 'member',
        status: 'active',
        created_at: now,
        updated_at: now,
      })
      .execute()

    const blocked = await uploadShareable(
      db,
      {
        id: 'slot-4',
        email: 'slot-4@example.com',
        emailVerified: true,
        workspaceId: TEAM_WS,
        hd: 'example.com',
      },
      {
        file: htmlFile('blocked.html', '<p>blocked</p>'),
        visibility: 'private',
        grantEmails: [],
        containerId: null,
        stableKey: null,
        contributorGuardrailLimit: 3,
      },
    )
    expect(blocked).toEqual({ kind: 'contributor-limit-exceeded' })

    await removeMember()

    const allowed = await uploadShareable(
      db,
      {
        id: 'slot-4',
        email: 'slot-4@example.com',
        emailVerified: true,
        workspaceId: TEAM_WS,
        hd: 'example.com',
      },
      {
        file: htmlFile('allowed.html', '<p>allowed</p>'),
        visibility: 'private',
      },
    )
    expect(allowed.kind).toBe('ok')
  })

  test('removed member artifacts remain in the old workspace for other members', async () => {
    const uploaded = await uploadMemberArtifact()
    if (uploaded.kind !== 'ok') throw new Error('expected ok')

    const now = '2026-05-22T00:00:00.000Z'
    await db
      .insertInto('comment_threads')
      .values({
        id: 'thread-1',
        shareable_id: uploaded.id,
        status: 'open',
        created_by_id: REMOVED_MEMBER_ID,
        resolved_by_id: null,
        resolved_at: null,
        created_at: now,
        updated_at: now,
      })
      .execute()
    await db
      .insertInto('comment_messages')
      .values({
        id: 'message-1',
        thread_id: 'thread-1',
        body: 'keep me',
        agent: null,
        created_by_id: REMOVED_MEMBER_ID,
        created_at: now,
        updated_at: now,
      })
      .execute()

    await removeMember()

    const shareable = await db
      .selectFrom('shareables')
      .select(['id', 'workspace_id', 'owner_user_id'])
      .where('id', '=', uploaded.id)
      .executeTakeFirstOrThrow()
    expect(shareable).toMatchObject({
      id: uploaded.id,
      workspace_id: TEAM_WS,
      owner_user_id: REMOVED_MEMBER_ID,
    })

    const versions = await db
      .selectFrom('versions')
      .select('id')
      .where('shareable_id', '=', uploaded.id)
      .execute()
    expect(versions).toHaveLength(1)

    const comments = await db
      .selectFrom('comment_messages')
      .select('body')
      .where('thread_id', '=', 'thread-1')
      .execute()
    expect(comments).toEqual([{ body: 'keep me' }])

    const access = await loadCommentAccess(db, TEAM_ADMIN, uploaded.id)
    expect(access?.shareableId).toBe(uploaded.id)

    const adminArtifact = await uploadShareable(db, TEAM_ADMIN, {
      file: htmlFile('admin-owned.html', '<p>admin</p>'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: TEAM_PROJECT,
    })
    expect(adminArtifact.kind).toBe('ok')
    if (adminArtifact.kind !== 'ok') throw new Error('expected ok')

    const updated = await createVersion({
      db,
      user: TEAM_ADMIN,
      shareableId: adminArtifact.id,
      file: htmlFile('admin-owned.html', '<p>admin v2</p>'),
    })
    expect(updated.kind).toBe('ok')
  })
})

describe('publisher single-file provenance', () => {
  let db: Kysely<DB>
  const authority = {
    kind: 'publisher' as const,
    familyId: 'publisher-family',
    workspaceId: 'ws-a',
    publisherClientId: 'publisher-client',
    publisherClientName: 'Dashboard',
  }
  beforeEach(async () => {
    const fixture = createD1BatchFixture({ sqlite: sqliteRef })
    db = fixture.db
    sqliteRef.current = fixture.sqlite
    sqliteRef.failNextBatch = false
    sqliteRef.beforeNextBatch = null
    sqliteRef.afterNextBatch = null
    storageMock.putArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifacts.mockReset().mockResolvedValue(undefined)
    await seed(db)
    fixture.sqlite.exec(`
      INSERT INTO publisher_clients (id, user_id, workspace_id, name, created_at) VALUES ('publisher-client', 'owner-1', 'ws-a', 'Dashboard', '2026-01-01');
      INSERT INTO publisher_clients (id, user_id, workspace_id, name, created_at) VALUES ('other-client', 'owner-1', 'ws-a', 'Other', '2026-01-01');
      INSERT INTO cli_family_authorities (family_id, user_id, preset, workspace_id, publisher_client_id, status, created_at, updated_at) VALUES ('publisher-family', 'owner-1', 'publisher', 'ws-a', 'publisher-client', 'active', '2026-01-01', '2026-01-01');
      INSERT INTO cli_refresh_credentials (id, user_id, token_hash, family_id, expires_at, created_at) VALUES ('publisher-credential', 'owner-1', 'publisher-hash', 'publisher-family', '2099-01-01', '2026-01-01');
    `)
  })
  afterEach(async () => {
    await db.destroy()
    sqliteRef.current = null
    sqliteRef.beforeNextBatch = null
  })
  async function create() {
    const result = await uploadShareable(db, OWNER, {
      file: htmlFile('dashboard.html', '<p>first</p>'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
      stableKey: null,
      authority,
    })
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') throw new Error('publisher create failed')
    return result
  }
  test('creates private home files and preserves provenance across human versions and sharing changes', async () => {
    const result = await create()
    const initial = await db
      .selectFrom('shareables')
      .selectAll()
      .where('id', '=', result.id)
      .executeTakeFirstOrThrow()
    expect(initial).toMatchObject({
      owner_user_id: OWNER.id,
      visibility: 'private',
      created_by_publisher_client_id: authority.publisherClientId,
    })
    expect(
      await db
        .selectFrom('artifact_containers')
        .select('kind')
        .where('id', '=', initial.container_id!)
        .executeTakeFirst(),
    ).toEqual({ kind: 'inbox' })
    const human = await createVersion({
      db,
      user: OWNER,
      shareableId: result.id,
      file: htmlFile('human.html', '<p>human</p>'),
    })
    expect(human.kind).toBe('ok')
    await db
      .updateTable('shareables')
      .set({ visibility: 'workspace', name: 'Chosen name', retain_versions: 4 })
      .where('id', '=', result.id)
      .execute()
    const before = await db
      .selectFrom('shareables')
      .selectAll()
      .where('id', '=', result.id)
      .executeTakeFirstOrThrow()
    const update = await createVersion({
      db,
      user: OWNER,
      authority,
      shareableId: result.id,
      expectedCurrentVersionId: before.current_version_id!,
      file: htmlFile('machine.html', '<p>machine</p>'),
    })
    expect(update.kind).toBe('ok')
    const after = await db
      .selectFrom('shareables')
      .selectAll()
      .where('id', '=', result.id)
      .executeTakeFirstOrThrow()
    for (const field of [
      'name',
      'visibility',
      'owner_user_id',
      'container_id',
      'retain_versions',
      'created_by_publisher_client_id',
    ] as const)
      expect(after[field]).toEqual(before[field])
    expect(
      await db
        .selectFrom('versions')
        .select('created_by_publisher_client_id')
        .where('id', '=', after.current_version_id!)
        .executeTakeFirst(),
    ).toEqual({ created_by_publisher_client_id: authority.publisherClientId })
  })
  test.each([
    'missing-version',
    'stale-version',
    'human-origin',
    'other-client',
    'transferred',
    'static-site',
    'revoked',
  ])('rejects %s without publishing', async (mode) => {
    const result = await create()
    if (mode === 'human-origin')
      await db
        .updateTable('shareables')
        .set({ created_by_publisher_client_id: null })
        .where('id', '=', result.id)
        .execute()
    if (mode === 'other-client')
      await db
        .updateTable('shareables')
        .set({ created_by_publisher_client_id: 'other-client' })
        .where('id', '=', result.id)
        .execute()
    if (mode === 'transferred') {
      await seedUser(db, 'other-owner')
      await db
        .updateTable('shareables')
        .set({ owner_user_id: 'other-owner' })
        .where('id', '=', result.id)
        .execute()
    }
    if (mode === 'static-site')
      await db
        .updateTable('shareables')
        .set({ artifact_kind: 'static_site' })
        .where('id', '=', result.id)
        .execute()
    if (mode === 'revoked')
      await db
        .updateTable('cli_family_authorities')
        .set({ status: 'revoked' })
        .where('family_id', '=', authority.familyId)
        .execute()
    const before = await db.selectFrom('shareables').selectAll().execute()
    const versions = await db.selectFrom('versions').selectAll().execute()
    const args = {
      db,
      user: OWNER,
      authority,
      shareableId: result.id,
      file: htmlFile('next.html', '<p>next</p>'),
    }
    const update =
      mode === 'missing-version'
        ? await createVersion(args)
        : await createVersion({
            ...args,
            expectedCurrentVersionId:
              mode === 'stale-version' ? 'stale-version' : result.versionId,
          })
    expect(update.kind).not.toBe('ok')
    expect(await db.selectFrom('shareables').selectAll().execute()).toEqual(
      before,
    )
    expect(await db.selectFrom('versions').selectAll().execute()).toEqual(
      versions,
    )
    expect(
      await db.selectFrom('shareable_grants').selectAll().execute(),
    ).toEqual([])
  })
  test.each(['transfer', 'revoke', 'competing-version'])(
    'rechecks %s at the commit boundary and compensates storage',
    async (mode) => {
      const result = await create()
      await seedUser(db, 'other-owner')
      const before = await db.selectFrom('versions').selectAll().execute()
      storageMock.deleteArtifact.mockClear()
      storageMock.putArtifact.mockImplementationOnce(async () => {
        sqliteRef.beforeNextBatch = async () => {
          if (mode === 'transfer')
            await db
              .updateTable('shareables')
              .set({ owner_user_id: 'other-owner' })
              .where('id', '=', result.id)
              .execute()
          if (mode === 'revoke')
            await db
              .updateTable('cli_family_authorities')
              .set({ status: 'revoked' })
              .where('family_id', '=', authority.familyId)
              .execute()
          if (mode === 'competing-version')
            await db
              .updateTable('shareables')
              .set({ current_version_id: null })
              .where('id', '=', result.id)
              .execute()
        }
      })
      const update = await createVersion({
        db,
        user: OWNER,
        authority,
        shareableId: result.id,
        expectedCurrentVersionId: result.versionId,
        file: htmlFile('next.html', '<p>next</p>'),
      })
      expect(update.kind).not.toBe('ok')
      expect(await db.selectFrom('versions').selectAll().execute()).toEqual(
        before,
      )
      expect(storageMock.deleteArtifact).toHaveBeenCalledOnce()
    },
  )
})

describe('destination commit races', () => {
  let db: Kysely<DB>
  const now = '2026-09-17T00:00:00.000Z'
  const agent: CliAuthority = {
    kind: 'agent',
    familyId: 'placement-family',
    workspaceId: OWNER.workspaceId,
    projectId: 'project-a',
    projectNameSnapshot: 'Project A',
    agentProfileId: 'placement-agent',
  }
  beforeEach(async () => {
    const fixture = createD1BatchFixture({ sqlite: sqliteRef })
    db = fixture.db
    sqliteRef.current = fixture.sqlite
    sqliteRef.beforeNextBatch = null
    sqliteRef.afterNextBatch = null
    sqliteRef.failNextBatch = false
    nanoidMock.reset()
    storageMock.putArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifacts.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifactsByPrefix.mockReset().mockResolvedValue(undefined)
    artifactLiveMock.notifyVersionChanged.mockClear()
    await seed(db)
    await db
      .updateTable('workspaces')
      .set({ link_sharing_enabled: 1 })
      .where('id', '=', OWNER.workspaceId)
      .execute()
    await seedProjectContainer(db)
    await db
      .updateTable('artifact_containers')
      .set({ base_visibility: 'private', created_by_id: null })
      .where('id', '=', 'project-a')
      .execute()
    await db
      .insertInto('project_share_defaults')
      .values({
        id: 'placement-grant',
        project_container_id: 'project-a',
        email: OWNER.email,
        role: 'contributor',
        created_by_id: OWNER.id,
        created_at: now,
        updated_at: now,
      })
      .execute()
    await db
      .insertInto('agent_profiles')
      .values({
        id: 'placement-agent',
        user_id: OWNER.id,
        workspace_id: OWNER.workspaceId,
        created_at: now,
      })
      .execute()
    sqliteRef.current!
      .exec(`INSERT INTO cli_family_authorities (family_id,user_id,preset,workspace_id,project_id,project_name_snapshot,agent_profile_id,status,created_at,updated_at) VALUES ('placement-family','owner-1','agent','ws-a','project-a','Project','placement-agent','active','2026-01-01','2026-01-01');
INSERT INTO cli_refresh_credentials (id,user_id,token_hash,family_id,expires_at,created_at) VALUES ('placement-family','owner-1','placement-family-hash','placement-family','2099-01-01','2026-01-01');`)
  })
  afterEach(async () => {
    await db.destroy()
    sqliteRef.current = null
    sqliteRef.beforeNextBatch = null
  })

  function snapshot() {
    return [
      'shareables',
      'versions',
      'version_files',
      'artifact_keys',
      'shareable_grants',
      'project_pins',
      'events',
      'audit_events',
      'slack_notification_outbox',
      'link_publication_attempts',
      'link_publications',
    ].map((table) =>
      sqliteRef.current!.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
    )
  }

  const changes = [
    'allowed',
    'archive',
    'grant-downgrade',
    'unverify',
    'email-change',
    'removed',
  ] as const
  const families = [
    'file-create',
    'bundle-create',
    'agent-file-version',
    'agent-bundle-version',
    'keyed-file-version',
    'keyed-bundle-version',
    'keyed-human-bundle-version',
  ] as const
  test.each(
    families.flatMap((family) => changes.map((change) => ({ family, change }))),
  )('$family / $change', async ({ family, change }) => {
    const file = () => htmlFile('index.html', '<p>placement</p>')
    const bundle = family.includes('bundle')
    let id = '',
      versionId = ''
    let keyId: string | null = null
    if (family.endsWith('version')) {
      if (bundle) {
        const started = await beginStaticSiteBundleUploadSession(
          db,
          OWNER,
          'project-a',
          family.startsWith('keyed') ? 'stable-key' : null,
        )
        if (started.kind !== 'ok') throw new Error('setup failed')
        expect((await started.session.addFile(file())).kind).toBe('ok')
        const created = await started.session.commit('project')
        if (created.kind !== 'ok') throw new Error(`setup: ${created.kind}`)
        id = created.id
        versionId = created.versionId
      } else {
        const created = await uploadShareable(db, OWNER, {
          file: file(),
          visibility: 'project',
          grantEmails: [],
          containerId: 'project-a',
          stableKey: family.startsWith('keyed') ? 'stable-key' : null,
        })
        if (created.kind !== 'ok') throw new Error(`setup: ${created.kind}`)
        id = created.id
        versionId = created.versionId
      }
      if (family.startsWith('keyed'))
        keyId = (
          await db
            .selectFrom('artifact_keys')
            .select('id')
            .where('shareable_id', '=', id)
            .executeTakeFirstOrThrow()
        ).id
    }
    const before = snapshot()
    const used = (
      await db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .where('id', '=', OWNER.workspaceId)
        .executeTakeFirstOrThrow()
    ).storage_used_bytes
    const notifications =
      artifactLiveMock.notifyVersionChanged.mock.calls.length
    let intercepted = false
    sqliteRef.beforeNextBatch = async () => {
      intercepted = true
      if (change === 'archive')
        await db
          .updateTable('artifact_containers')
          .set({ archived_at: now })
          .where('id', '=', 'project-a')
          .execute()
      if (change === 'grant-downgrade')
        await db
          .updateTable('project_share_defaults')
          .set({ role: 'viewer' })
          .where('id', '=', 'placement-grant')
          .execute()
      if (change === 'unverify')
        await db
          .updateTable('users')
          .set({ email_verified: 0 })
          .where('id', '=', OWNER.id)
          .execute()
      if (change === 'email-change')
        await db
          .updateTable('users')
          .set({ email: 'changed@example.com' })
          .where('id', '=', OWNER.id)
          .execute()
      if (change === 'removed')
        await db
          .updateTable('workspace_members')
          .set({ status: 'removed' })
          .where('user_id', '=', OWNER.id)
          .execute()
    }
    let result: { kind: string }
    if (family === 'file-create')
      result = await uploadShareable(db, OWNER, {
        file: file(),
        visibility: 'project',
        grantEmails: [],
        containerId: 'project-a',
        stableKey: 'stable-key',
      })
    else if (family === 'bundle-create') {
      const started = await beginStaticSiteBundleUploadSession(
        db,
        OWNER,
        'project-a',
        'stable-key',
      )
      if (started.kind !== 'ok') throw new Error('begin failed')
      expect((await started.session.addFile(file())).kind).toBe('ok')
      result = await started.session.commit('project')
    } else if (bundle) {
      const started = await beginStaticSiteBundleVersionUploadSession(
        db,
        OWNER,
        id,
        keyId,
        {
          ...(family === 'keyed-human-bundle-version'
            ? {}
            : { authority: agent, agentProfileId: agent.agentProfileId }),
          ...(keyId ? { expectedCurrentVersionId: versionId } : {}),
        },
      )
      if (started.kind !== 'ok') throw new Error(`begin: ${started.kind}`)
      expect((await started.session.addFile(file())).kind).toBe('ok')
      result = await started.session.commitVersion()
    } else
      result = await createVersion({
        db,
        user: OWNER,
        shareableId: id,
        file: file(),
        authority: agent,
        agentProfileId: agent.agentProfileId,
        ...(keyId
          ? { touchArtifactKeyId: keyId, expectedCurrentVersionId: versionId }
          : {}),
      })
    expect(intercepted).toBe(true)
    if (change === 'allowed') expect(result.kind).toBe('ok')
    else {
      expect(result.kind).toBe(
        family.endsWith('create') ? 'invalid-container' : 'not-found',
      )
      expect(snapshot()).toEqual(before)
      expect(
        (
          await db
            .selectFrom('workspaces')
            .select('storage_used_bytes')
            .where('id', '=', OWNER.workspaceId)
            .executeTakeFirstOrThrow()
        ).storage_used_bytes,
      ).toBe(used)
      expect(
        (
          await db
            .selectFrom('workspace_members')
            .select('pending_uploads')
            .where('user_id', '=', OWNER.id)
            .executeTakeFirstOrThrow()
        ).pending_uploads,
      ).toBe(0)
      expect(
        storageMock.deleteArtifact.mock.calls.length +
          storageMock.deleteArtifacts.mock.calls.length +
          storageMock.deleteArtifactsByPrefix.mock.calls.length,
      ).toBeGreaterThan(0)
      expect(artifactLiveMock.notifyVersionChanged.mock.calls.length).toBe(
        notifications,
      )
    }
  })

  test('agent append denies an unapproved destination before reading source', async () => {
    const created = await uploadShareable(db, OWNER, {
      file: htmlFile('index.html', 'source'),
      visibility: 'private',
      grantEmails: [],
    })
    if (created.kind !== 'ok') throw new Error('setup failed')
    storageMock.getArtifact.mockReset()
    expect(
      await appendAs(db, OWNER, created.id, 'denied', {
        authority: agent,
      }),
    ).toEqual({ kind: 'not-found' })
    expect(storageMock.getArtifact).not.toHaveBeenCalled()
  })

  test.each([false, true])(
    'agent append retains destination authority at commit (revoked=%s)',
    async (revoked) => {
      const created = await uploadShareable(db, OWNER, {
        file: htmlFile('index.html', '<p>source</p>'),
        visibility: 'project',
        grantEmails: [],
        containerId: 'project-a',
      })
      if (created.kind !== 'ok') throw new Error('setup failed')
      const before = snapshot()
      storageMock.getArtifact.mockResolvedValueOnce({
        body: new Response('<p>source</p>').body,
        size: 13,
      })
      sqliteRef.beforeNextBatch = async () => {
        if (revoked) {
          await db
            .updateTable('project_share_defaults')
            .set({ role: 'viewer' })
            .where('id', '=', 'placement-grant')
            .execute()
        }
      }
      const result = await publishArtifact({
        db,
        actor: {
          kind: 'agent',
          user: { ...OWNER, kind: 'human', selfUploadEnabled: true },
          authority: agent,
        },
        target: { kind: 'append', artifactId: created.id },
        content: { kind: 'append', content: '<p>appended</p>' },
      })
      expect(result.kind).toBe(revoked ? 'not-found' : 'ok')
      if (revoked) {
        expect(snapshot()).toEqual(before)
        expect(storageMock.deleteArtifact).toHaveBeenCalled()
      }
    },
  )

  test.each([false, true])(
    'owner placement edits remain same-workspace when adding grants=%s',
    async (withGrants) => {
      await seedExternalProject(db)
      const project = await db
        .selectFrom('artifact_containers')
        .selectAll()
        .where('id', '=', EXT_PROJECT)
        .executeTakeFirstOrThrow()
      await db
        .insertInto('artifact_containers')
        .values({
          ...project,
          id: 'external-destination',
          name: 'External destination',
          created_by_id: OWNER.id,
        })
        .execute()
      await db
        .insertInto('project_share_defaults')
        .values({
          id: 'external-destination-grant',
          project_container_id: 'external-destination',
          email: OWNER.email,
          role: 'contributor',
          created_by_id: OWNER.id,
          created_at: now,
          updated_at: now,
        })
        .execute()
      const created = await uploadShareable(db, OWNER, {
        file: htmlFile('index.html', '<p>external</p>'),
        visibility: 'private',
        grantEmails: [],
        containerId: EXT_PROJECT,
      })
      if (created.kind !== 'ok') throw new Error('setup failed')
      const before = snapshot()
      expect(
        await editShareableSettings(db, OWNER, created.id, {
          title: 'Must not change',
          destination: { type: 'project', projectId: 'external-destination' },
          ...(withGrants ? { addEmails: ['viewer@example.com'] } : {}),
        }),
      ).toEqual({ kind: 'not-found' })
      expect(snapshot()).toEqual(before)
      // External ownership still permits a metadata-only edit.
      expect(
        (
          await editShareableSettings(db, OWNER, created.id, {
            title: 'Allowed title',
          })
        ).kind,
      ).toBe('ok')
    },
  )

  test.each(['link', 'workspace'] as const)(
    'placement-only title edit preserves %s after sharing policies change',
    async (visibility) => {
      const created = await uploadShareable(db, OWNER, {
        file: htmlFile('index.html', '<p>source</p>'),
        visibility: visibility,
      })
      if (created.kind !== 'ok') throw new Error('setup failed')
      const publications = await db
        .selectFrom('link_publications')
        .selectAll()
        .execute()
      const events = await db.selectFrom('events').selectAll().execute()
      await db
        .updateTable('workspaces')
        .set({ link_sharing_enabled: 0 })
        .where('id', '=', OWNER.workspaceId)
        .execute()
      await db
        .insertInto('project_share_defaults')
        .values({
          id: 'destination-viewer',
          project_container_id: 'project-a',
          email: 'viewer@example.com',
          role: 'viewer',
          created_by_id: OWNER.id,
          created_at: now,
          updated_at: now,
        })
        .execute()
      const edited = await editShareableSettings(
        db,
        { ...OWNER, hd: null },
        created.id,
        {
          title: 'New title',
          destination: { type: 'project', projectId: 'project-a' },
        },
      )
      expect(edited.kind).toBe('ok')
      expect(
        await db
          .selectFrom('shareables')
          .select(['visibility', 'title_override', 'container_id'])
          .where('id', '=', created.id)
          .executeTakeFirstOrThrow(),
      ).toEqual({
        visibility,
        title_override: 'New title',
        container_id: 'project-a',
      })
      expect(
        await db.selectFrom('link_publications').selectAll().execute(),
      ).toEqual(publications)
      expect(await db.selectFrom('events').selectAll().execute()).toEqual(
        events,
      )
      expect(
        await db.selectFrom('shareable_grants').selectAll().execute(),
      ).toEqual([])
      expect(
        await db.selectFrom('link_publication_attempts').selectAll().execute(),
      ).toEqual([])
    },
  )

  test.each([false, true])(
    'link edit to home checks live membership: removed=%s',
    async (removed) => {
      const created = await uploadShareable(db, OWNER, {
        file: htmlFile('index.html', '<p>source</p>'),
        visibility: 'project',
        grantEmails: [],
        containerId: 'project-a',
      })
      if (created.kind !== 'ok') throw new Error('setup failed')
      const before = snapshot()
      sqliteRef.beforeNextBatch = async () => {
        if (removed)
          await db
            .updateTable('workspace_members')
            .set({ status: 'removed' })
            .where('user_id', '=', OWNER.id)
            .execute()
      }
      const result = await editShareableSettings(db, OWNER, created.id, {
        destination: { type: 'inbox' },
        visibility: 'link',
      })
      expect(result.kind).toBe(removed ? 'invalid-destination' : 'ok')
      if (removed) expect(snapshot()).toEqual(before)
      else
        expect(
          await db
            .selectFrom('shareables')
            .select('visibility')
            .where('id', '=', created.id)
            .executeTakeFirstOrThrow(),
        ).toEqual({ visibility: 'link' })
    },
  )

  test('home placement converts a concurrent project visibility without restoring the stale link', async () => {
    const created = await uploadShareable(db, OWNER, {
      file: htmlFile('index.html', '<p>source</p>'),
      visibility: 'link',
      grantEmails: [],
      containerId: 'project-a',
    })
    if (created.kind !== 'ok') throw new Error('setup failed')
    sqliteRef.beforeNextBatch = async () => {
      await db
        .updateTable('shareables')
        .set({ visibility: 'project' })
        .where('id', '=', created.id)
        .execute()
    }
    expect(
      (
        await editShareableSettings(db, OWNER, created.id, {
          title: 'Moved home',
          destination: { type: 'inbox' },
        })
      ).kind,
    ).toBe('ok')
    expect(
      await db
        .selectFrom('shareables')
        .select(['visibility', 'link_expires_at'])
        .where('id', '=', created.id)
        .executeTakeFirstOrThrow(),
    ).toEqual({ visibility: 'private', link_expires_at: null })
    const event = await db
      .selectFrom('events')
      .select('payload')
      .where('shareable_id', '=', created.id)
      .where('type', '=', 'visibility_changed')
      .executeTakeFirstOrThrow()
    expect(JSON.parse(event.payload!)).toMatchObject({
      from: 'project',
      to: 'private',
    })
  })

  test.each(['project', 'private', 'workspace', 'link', undefined] as const)(
    'mixed placement / %s rolls back title, grants and visibility on denial',
    async (visibility) => {
      const created = await uploadShareable(db, OWNER, {
        file: htmlFile('index.html', '<p>source</p>'),
        visibility: 'private',
      })
      if (created.kind !== 'ok') throw new Error('setup failed')
      const before = snapshot()
      sqliteRef.beforeNextBatch = async () => {
        await db
          .updateTable('project_share_defaults')
          .set({ role: 'viewer' })
          .where('id', '=', 'placement-grant')
          .execute()
      }
      const result = await editShareableSettings(db, OWNER, created.id, {
        destination: { type: 'project', projectId: 'project-a' },
        title: 'Must roll back',
        visibility,
        addEmails: ['viewer@example.com'],
      })
      expect(result).toEqual({ kind: 'invalid-destination' })
      expect(snapshot()).toEqual(before)
    },
  )

  test.each([
    { kind: 'file', revoke: false },
    { kind: 'file', revoke: true },
    { kind: 'bundle', revoke: false },
    { kind: 'bundle', revoke: true },
  ])(
    'ordinary external owner version $kind (revoke=$revoke)',
    async ({ kind, revoke }) => {
      await seedExternalProject(db)
      const file = () => htmlFile('index.html', '<p>external owner</p>')
      let id: string
      if (kind === 'file') {
        const created = await uploadShareable(db, OWNER, {
          file: file(),
          visibility: 'private',
          grantEmails: [],
          containerId: EXT_PROJECT,
        })
        if (created.kind !== 'ok') throw new Error(created.kind)
        id = created.id
      } else {
        const started = await beginStaticSiteBundleUploadSession(
          db,
          OWNER,
          EXT_PROJECT,
        )
        if (started.kind !== 'ok') throw new Error(started.kind)
        expect((await started.session.addFile(file())).kind).toBe('ok')
        const created = await started.session.commit('private')
        if (created.kind !== 'ok') throw new Error(created.kind)
        id = created.id
      }
      const before = snapshot()
      const quota = await db
        .selectFrom('workspaces')
        .select('storage_used_bytes')
        .where('id', '=', EXT_WS)
        .executeTakeFirstOrThrow()
      const notifications =
        artifactLiveMock.notifyVersionChanged.mock.calls.length
      let intercepted = false
      sqliteRef.beforeNextBatch = async () => {
        intercepted = true
        if (revoke)
          await db
            .updateTable('workspaces')
            .set({ external_posting_enabled: 0 })
            .where('id', '=', EXT_WS)
            .execute()
      }
      let result: { kind: string }
      if (kind === 'file')
        result = await createVersion({
          db,
          user: OWNER,
          shareableId: id,
          file: file(),
        })
      else {
        const started = await beginStaticSiteBundleVersionUploadSession(
          db,
          OWNER,
          id,
          null,
        )
        if (started.kind !== 'ok') throw new Error(started.kind)
        expect((await started.session.addFile(file())).kind).toBe('ok')
        result = await started.session.commitVersion()
      }
      expect(intercepted).toBe(true)
      expect(result.kind).toBe(revoke ? 'invalid-container' : 'ok')
      if (revoke) {
        expect(snapshot()).toEqual(before)
        expect(
          await db
            .selectFrom('workspaces')
            .select('storage_used_bytes')
            .where('id', '=', EXT_WS)
            .executeTakeFirstOrThrow(),
        ).toEqual(quota)
        expect(artifactLiveMock.notifyVersionChanged.mock.calls.length).toBe(
          notifications,
        )
        expect(
          storageMock.deleteArtifact.mock.calls.length +
            storageMock.deleteArtifacts.mock.calls.length +
            storageMock.deleteArtifactsByPrefix.mock.calls.length,
        ).toBeGreaterThan(0)
      }
    },
  )

  test.each(['file', 'bundle'] as const)(
    'external policy revocation denies %s create and cleans up',
    async (kind) => {
      await seedExternalProject(db)
      const before = snapshot()
      sqliteRef.beforeNextBatch = async () => {
        await db
          .updateTable('workspaces')
          .set({ external_posting_enabled: 0 })
          .where('id', '=', EXT_WS)
          .execute()
      }
      let result: { kind: string }
      if (kind === 'file')
        result = await uploadShareable(db, OWNER, {
          file: htmlFile('index.html', '<p>external</p>'),
          visibility: 'private',
          grantEmails: [],
          containerId: EXT_PROJECT,
        })
      else {
        const started = await beginStaticSiteBundleUploadSession(
          db,
          OWNER,
          EXT_PROJECT,
        )
        if (started.kind !== 'ok') throw new Error('begin failed')
        await started.session.addFile(htmlFile('index.html', '<p>external</p>'))
        result = await started.session.commit('private')
      }
      expect(result).toEqual({ kind: 'invalid-container' })
      expect(snapshot()).toEqual(before)
      expect(
        storageMock.deleteArtifact.mock.calls.length +
          storageMock.deleteArtifacts.mock.calls.length +
          storageMock.deleteArtifactsByPrefix.mock.calls.length,
      ).toBeGreaterThan(0)
    },
  )
})
