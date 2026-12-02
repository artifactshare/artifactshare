import { inventory, type Source } from '../search-index/inventory.server'
import type { DatabaseSync } from 'node:sqlite'
import { sql, type Compilable, type Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { seedUser, seedWorkspace } from '~/test/db-seed-fixture'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'
import {
  bindTrustedBridgeRequest,
  conversationProjectName,
} from './bridge-conversation-binding.server'
import type { TrustedBridgeContext } from './bridge-request-validation.server'
import { deleteProjectContainer } from '../project/project-lifecycle.server'
import { projectPlacementSql } from '~/modules/access'

const bucketState = vi.hoisted(() => new Map<string, Uint8Array>())
const notifyVersionChanged = vi.hoisted(() => vi.fn())
const d1BatchHook = vi.hoisted(() => ({
  callback: null as null | ((sqlStatements: string[]) => void),
}))
const bucketPutHook = vi.hoisted(() => ({
  callback: null as null | (() => void),
}))
const shareableIdQueue = vi.hoisted(() => [] as string[])
const publishBoundaryCall = vi.hoisted(() => vi.fn())
const bucket = vi.hoisted(() => ({
  put: vi.fn(async (key: string, body: ArrayBuffer | Uint8Array | Blob) => {
    const buffer =
      body instanceof Blob
        ? await body.arrayBuffer()
        : body instanceof ArrayBuffer
          ? body
          : new Uint8Array(body).buffer
    bucketState.set(key, new Uint8Array(buffer))
    bucketPutHook.callback?.()
  }),
  get: vi.fn(async (key: string) => {
    const bytes = bucketState.get(key)
    if (!bytes) return null
    const blob = new Blob([new Uint8Array(bytes)])
    return {
      body: blob.stream(),
      text: () => blob.text(),
      size: bytes.byteLength,
      uploaded: new Date(),
    }
  }),
  delete: vi.fn(async (keys: string | string[]) => {
    for (const key of Array.isArray(keys) ? keys : [keys]) {
      bucketState.delete(key)
    }
  }),
  list: vi.fn(async ({ prefix }: { prefix: string }) => ({
    objects: [...bucketState.keys()]
      .filter((key) => key.startsWith(prefix))
      .map((key) => ({ key })),
    truncated: false,
  })),
}))

const searchSync = vi.hoisted(() => ({
  enabled: false,
  sync: vi.fn(),
  tasks: [] as Promise<unknown>[],
}))
vi.mock('cloudflare:workers', () => ({
  waitUntil: (promise: Promise<unknown>) => searchSync.tasks.push(promise),
  env: {
    get WORKSPACE_SEARCH_INDEX() {
      return searchSync.enabled
        ? { getByName: () => ({ sync: searchSync.sync }) }
        : undefined
    },
    BUCKET: bucket,
    ARTIFACT_LIVE: {
      getByName: () => ({ notifyVersionChanged }),
    },
  },
}))

vi.mock('~/lib/shareable-id', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/lib/shareable-id')>()
  return {
    ...actual,
    createShareableId: () =>
      shareableIdQueue.shift() ?? actual.createShareableId(),
  }
})

vi.mock('~/lib/d1-batch.server', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/lib/d1-batch.server')>()
  return {
    ...actual,
    runD1Batch: async (
      database: Kysely<DB>,
      ...queries: Compilable<unknown>[]
    ) => {
      d1BatchHook.callback?.(queries.map((query) => query.compile().sql))
      return actual.runD1Batch(database, ...queries)
    },
  }
})

vi.mock('~/modules/publish', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/modules/publish')>()
  return {
    ...actual,
    publish: (intent: Parameters<typeof actual.publish>[0]) => {
      publishBoundaryCall(intent)
      return actual.publish(intent)
    },
  }
})

const authority = {
  kind: 'bridge' as const,
  familyId: 'family-1',
  bridgeAuthorityId: 'bridge-1',
  workspaceId: 'ws1',
  fallbackProjectId: 'fallback-1',
  agentProfileId: 'agent-1',
  sourceKind: 'qm',
  sourceInstallationId: 'install-1',
  externalWorkspaceId: 'slack-ws-1',
}

let sqlite: DatabaseSync
let db: Kysely<DB>

function context(
  overrides: Partial<TrustedBridgeContext> = {},
): TrustedBridgeContext {
  return {
    requestId: 'request-1',
    source: {
      kind: 'qm',
      installationId: 'install-1',
      externalWorkspaceId: 'slack-ws-1',
    },
    conversation: {
      currentId: 'channel-1',
      ids: ['channel-1'],
      kind: 'public_channel',
      name: 'design',
      privacyCheckedAt: '2026-08-26T00:00:00.000Z',
    },
    requester: {
      stableId: 'person-1',
      verifiedEmail: 'person@example.com',
      displayName: 'Person',
    },
    ...overrides,
  }
}

function seedProject(id: string, name: string, visibility = 'workspace') {
  sqlite
    .prepare(
      `INSERT INTO artifact_containers (
        id, workspace_id, kind, created_by_id, name, base_visibility,
        created_at, updated_at
      ) VALUES (?, 'ws1', 'project', 'bot1', ?, ?,
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    .run(id, name, visibility)
}

function seedMapping(
  id: string,
  projectId: string,
  conversationId: string,
  visibility: 'workspace' | 'private' = 'workspace',
) {
  sqlite
    .prepare(
      `INSERT INTO bridge_conversations (
        id, bridge_authority_id, project_id, conversation_kind,
        privacy_ceiling, privacy_epoch, created_at, updated_at
      ) VALUES (?, 'bridge-1', ?, 'public_channel', ?, ?,
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    .run(id, projectId, visibility, visibility === 'private' ? 1 : 0)
  sqlite
    .prepare(
      `INSERT INTO bridge_conversation_ids (
        mapping_id, bridge_authority_id, external_conversation_id, created_at
      ) VALUES (?, 'bridge-1', ?, '2026-01-01T00:00:00.000Z')`,
    )
    .run(id, conversationId)
}

beforeEach(() => {
  searchSync.enabled = false
  searchSync.sync.mockReset()
  searchSync.tasks = []
  vi.clearAllMocks()
  d1BatchHook.callback = null
  bucketPutHook.callback = null
  shareableIdQueue.length = 0
  bucketState.clear()
  notifyVersionChanged.mockReset()
  const fixture = createMigratedInMemoryDb()
  sqlite = fixture.sqlite
  db = fixture.db
  seedWorkspace(sqlite)
  seedUser(sqlite, 'admin')
  sqlite
    .prepare(
      `INSERT INTO users (
        id, email, email_verified, name, created_at, updated_at,
        workspace_id, kind
      ) VALUES ('bot1', 'bot@bots.artifactshare.invalid', 1, 'Bridge bot',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
        'ws1', 'bot')`,
    )
    .run()
  sqlite
    .prepare(
      `INSERT INTO workspace_members (
        workspace_id, user_id, role, status, created_at, updated_at
      ) VALUES ('ws1', 'bot1', 'member', 'active',
        '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    .run()
  seedProject('fallback-1', 'Fallback')
  sqlite
    .prepare(
      `INSERT INTO agent_profiles (id, user_id, workspace_id, created_at)
       VALUES ('agent-1', 'bot1', 'ws1', '2026-01-01T00:00:00.000Z')`,
    )
    .run()
  sqlite
    .prepare(
      `INSERT INTO bridge_authorities (
        id, workspace_id, bot_user_id, agent_profile_id, source_kind,
        source_installation_id, external_workspace_id, fallback_project_id,
        created_at, updated_at
      ) VALUES ('bridge-1', 'ws1', 'bot1', 'agent-1', 'qm', 'install-1',
        'slack-ws-1', 'fallback-1', '2026-01-01T00:00:00.000Z',
        '2026-01-01T00:00:00.000Z')`,
    )
    .run()
})

afterEach(async () => {
  await db.destroy()
})

describe.each([
  ['mapped', 'file', 'publish'],
  ['mapped', 'file', 'update'],
  ['mapped', 'file', 'append'],
  ['fallback', 'file', 'publish'],
  ['fallback', 'file', 'update'],
  ['fallback', 'file', 'append'],
  ['mapped', 'static_site', 'publish'],
  ['mapped', 'static_site', 'update'],
  ['fallback', 'static_site', 'publish'],
  ['fallback', 'static_site', 'update'],
] as const)(
  '%s %s %s bridge placement',
  (destination, contentKind, operation) => {
    test.each([
      'workspace',
      'contributor',
      'manager',
      'removed',
      'viewer',
      'revoked',
      'unverified',
      'workspace-unverified',
    ] as const)(
      '%s uses the live restricted-agent policy',
      async (permission) => {
        const projectId = destination === 'mapped' ? 'project-1' : 'fallback-1'
        const workspaceVisible = permission.startsWith('workspace')
        if (destination === 'mapped') {
          seedProject(
            projectId,
            'Placement',
            workspaceVisible ? 'workspace' : 'private',
          )
          seedMapping('mapping-1', projectId, 'channel-1')
        } else {
          sqlite
            .prepare(
              'UPDATE artifact_containers SET base_visibility = ? WHERE id = ?',
            )
            .run(workspaceVisible ? 'workspace' : 'private', projectId)
        }
        if (!workspaceVisible) {
          sqlite
            .prepare(
              `INSERT INTO project_share_defaults
          (id, project_container_id, email, role, created_at, updated_at)
          VALUES ('placement-grant', ?, 'bot@bots.artifactshare.invalid', ?, '2026-01-01', '2026-01-01')`,
            )
            .run(
              projectId,
              permission === 'manager' ? 'manager' : 'contributor',
            )
        }
        const { executeBridgeRequest } =
          await import('./bridge-publishing.server')
        const body = new TextEncoder().encode(
          contentKind === 'file' ? '# Placement' : '<h1>Placement</h1>',
        )
        const metadata = await fileMetadata({
          requestId: 'placement-control',
          body,
          path: contentKind === 'file' ? 'note.md' : 'index.html',
          mediaType: contentKind === 'file' ? 'text/markdown' : 'text/html',
          conversationKind: destination === 'mapped' ? 'public_channel' : 'dm',
        })
        metadata.content.kind = contentKind
        const publish = (requestId: string, targetArtifactId?: string) =>
          executeBridgeRequest(
            db,
            authority,
            bridgeUser(),
            {
              ...metadata,
              request_id: requestId,
              ...(targetArtifactId
                ? { operation, target_artifact_id: targetArtifactId }
                : {}),
            },
            [
              new File([body], metadata.content.files[0]!.path, {
                type: metadata.content.files[0]!.media_type,
              }),
            ],
            'https://artifactshare.com',
          )
        searchSync.enabled = true
        const observed: Source[][] = []
        searchSync.sync.mockImplementation(async (workspaceId: string) => {
          observed.push(await inventory(db, workspaceId).execute())
        })
        const control = await publish('placement-control')
        expect(control.kind).toBe('ok')
        if (control.kind !== 'ok') return
        await Promise.all(searchSync.tasks)
        expect(
          observed.flat().some((row) => row.id === control.result.artifact.id),
        ).toBe(true)
        observed.length = 0

        const originalArtifact = sqlite
          .prepare('SELECT * FROM shareables')
          .get()
        const originalVersion = sqlite.prepare('SELECT * FROM versions').get()
        const storedObjects = [...bucketState.keys()]
        const used = sqlite
          .prepare('SELECT storage_used_bytes FROM workspaces')
          .get()
        if (permission === 'removed')
          sqlite.prepare('DELETE FROM project_share_defaults').run()
        if (permission === 'viewer')
          sqlite
            .prepare("UPDATE project_share_defaults SET role = 'viewer'")
            .run()
        if (permission === 'revoked')
          sqlite
            .prepare(
              "UPDATE workspace_members SET status = 'removed' WHERE user_id = 'bot1'",
            )
            .run()
        if (permission.endsWith('unverified'))
          sqlite
            .prepare("UPDATE users SET email_verified = 0 WHERE id = 'bot1'")
            .run()
        const allowed =
          workspaceVisible ||
          permission === 'contributor' ||
          permission === 'manager'
        const policy = await db
          .selectNoFrom(
            sql<number>`CASE WHEN ${projectPlacementSql(bridgeUser(), projectId, true)} THEN 1 ELSE 0 END`.as(
              'allowed',
            ),
          )
          .executeTakeFirstOrThrow()
        expect(policy.allowed).toBe(allowed ? 1 : 0)
        const result = await publish(
          'placement-next',
          operation === 'publish' ? undefined : control.result.artifact.id,
        )
        await Promise.all(searchSync.tasks)
        if (allowed) {
          expect(result.kind).toBe('ok')
          if (result.kind !== 'ok')
            throw new Error('expected published bridge result')
          const current = await inventory(db, authority.workspaceId)
            .where('s.id', '=', result.result.artifact.id)
            .executeTakeFirstOrThrow()
          expect(
            observed
              .flat()
              .some(
                (row) =>
                  row.id === current.id &&
                  row.current_version_id === current.current_version_id,
              ),
          ).toBe(true)
        } else {
          expect(observed).toEqual([])

          expect(result).toEqual({ kind: 'upload-failed' })
          expect([...bucketState.keys()]).toEqual(storedObjects)
          expect(sqlite.prepare('SELECT * FROM shareables').get()).toEqual(
            originalArtifact,
          )
          expect(sqlite.prepare('SELECT * FROM versions').get()).toEqual(
            originalVersion,
          )
          expect(
            sqlite.prepare('SELECT storage_used_bytes FROM workspaces').get(),
          ).toEqual(used)
        }
        for (const table of ['shareables', 'versions', 'bridge_operations']) {
          expect(
            sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get(),
          ).toEqual({
            count:
              allowed && (table !== 'shareables' || operation === 'publish')
                ? 2
                : 1,
          })
        }
        if (destination === 'mapped')
          expect(
            sqlite.prepare('SELECT project_id FROM bridge_conversations').get(),
          ).toEqual({ project_id: projectId })
        if (permission === 'revoked' || permission === 'unverified')
          expect(
            sqlite.prepare('SELECT role FROM project_share_defaults').get(),
          ).toEqual({ role: 'contributor' })
      },
    )
  },
)

describe('trusted bridge conversation binding', () => {
  test('truncates generated project names at a Unicode boundary', () => {
    const name = `${'a'.repeat(110)}😀tail`

    const result = conversationProjectName(name, 'project-abcdef')

    expect(result).toHaveLength(119)
    expect(result).not.toContain('\ud83d')
    expect(result).toBe(`${'a'.repeat(110)} · abcdef`)
  })

  test('resolves an existing mapping and records only the request binding', async () => {
    seedProject('project-1', 'Design')
    seedMapping('mapping-1', 'project-1', 'channel-1')

    const result = await bindTrustedBridgeRequest(db, authority, context())

    expect(result).toMatchObject({
      kind: 'ok',
      binding: {
        mapping: { id: 'mapping-1', projectId: 'project-1' },
        mappingCreated: false,
        projectCreated: false,
      },
    })
    expect(
      sqlite
        .prepare(
          `SELECT status, mapping_id FROM bridge_requests
           WHERE bridge_authority_id = 'bridge-1' AND request_id = 'request-1'`,
        )
        .get(),
    ).toEqual({ status: 'binding', mapping_id: 'mapping-1' })
  })

  test('creates a private project and mapping before later intent processing', async () => {
    const privateContext = context({
      conversation: {
        ...context().conversation,
        kind: 'private_channel',
        privacyCheckedAt: null,
      },
    })

    const result = await bindTrustedBridgeRequest(db, authority, privateContext)

    expect(result).toMatchObject({
      kind: 'ok',
      binding: {
        mapping: { privacyCeiling: 'private' },
        mappingCreated: true,
        projectCreated: true,
      },
    })
    const project = sqlite
      .prepare(
        `SELECT base_visibility FROM artifact_containers
         WHERE id = (SELECT project_id FROM bridge_conversations
           WHERE bridge_authority_id = 'bridge-1')`,
      )
      .get()
    expect(project).toEqual({ base_visibility: 'private' })
    expect(
      sqlite.prepare('SELECT email, role FROM project_share_defaults').all(),
    ).toEqual([
      { email: 'bot@bots.artifactshare.invalid', role: 'contributor' },
    ])
  })

  test('does not create private routing state if the bot stops at commit', async () => {
    const privateContext = context({
      conversation: {
        ...context().conversation,
        kind: 'private_channel',
        privacyCheckedAt: null,
      },
    })
    d1BatchHook.callback = (sqlStatements) => {
      if (
        !sqlStatements.some((statement) =>
          statement.includes('insert into "artifact_containers"'),
        )
      ) {
        return
      }
      d1BatchHook.callback = null
      sqlite
        .prepare(
          `UPDATE users SET bot_stopped_at = '2026-08-26T00:00:00.000Z'
           WHERE id = 'bot1'`,
        )
        .run()
    }

    await expect(
      bindTrustedBridgeRequest(db, authority, privateContext),
    ).resolves.toEqual({ kind: 'internal-error' })
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM artifact_containers
           WHERE id != 'fallback-1'`,
        )
        .get(),
    ).toEqual({ count: 0 })
    expect(
      sqlite
        .prepare(`SELECT COUNT(*) AS count FROM bridge_conversations`)
        .get(),
    ).toEqual({ count: 0 })
  })

  test('adopts a mapping created after the request was first bound', async () => {
    const first = await bindTrustedBridgeRequest(db, authority, context())
    expect(first).toMatchObject({ kind: 'ok', binding: { mapping: null } })

    seedProject('project-1', 'Design')
    seedMapping('mapping-1', 'project-1', 'channel-1')
    const retried = await bindTrustedBridgeRequest(db, authority, context())

    expect(retried).toMatchObject({
      kind: 'ok',
      binding: { mapping: { id: 'mapping-1', projectId: 'project-1' } },
    })
    expect(
      sqlite
        .prepare(
          `SELECT mapping_id FROM bridge_requests
           WHERE bridge_authority_id = 'bridge-1' AND request_id = 'request-1'`,
        )
        .get(),
    ).toEqual({ mapping_id: 'mapping-1' })
  })

  test('does not partially attach aliases when one is claimed concurrently', async () => {
    seedProject('project-1', 'Design')
    seedMapping('mapping-1', 'project-1', 'channel-1')
    seedProject('project-2', 'Other')
    seedMapping('mapping-2', 'project-2', 'channel-2')
    d1BatchHook.callback = (sqlStatements) => {
      if (
        !sqlStatements.some((statement) =>
          statement.includes('bridge_conversation_ids'),
        )
      ) {
        return
      }
      d1BatchHook.callback = null
      sqlite
        .prepare(
          `INSERT INTO bridge_conversation_ids (
            mapping_id, bridge_authority_id, external_conversation_id, created_at
          ) VALUES ('mapping-2', 'bridge-1', 'channel-claimed',
            '2026-01-01T00:00:00.000Z')`,
        )
        .run()
    }
    const aliased = context({
      conversation: {
        ...context().conversation,
        ids: ['channel-1', 'channel-new', 'channel-claimed'],
      },
    })

    await expect(
      bindTrustedBridgeRequest(db, authority, aliased),
    ).resolves.toEqual({ kind: 'conversation-identity-conflict' })
    expect(
      sqlite
        .prepare(
          `SELECT mapping_id FROM bridge_conversation_ids
           WHERE external_conversation_id = 'channel-new'`,
        )
        .get(),
    ).toBeUndefined()
  })

  test('reports a transient alias batch failure as retryable internal error', async () => {
    seedProject('project-1', 'Design')
    seedMapping('mapping-1', 'project-1', 'channel-1')
    d1BatchHook.callback = (sqlStatements) => {
      if (
        !sqlStatements.some((statement) =>
          statement.includes('bridge_conversation_ids'),
        )
      ) {
        return
      }
      d1BatchHook.callback = null
      throw new Error('D1 unavailable')
    }
    const aliased = context({
      conversation: {
        ...context().conversation,
        ids: ['channel-1', 'channel-new'],
      },
    })

    await expect(
      bindTrustedBridgeRequest(db, authority, aliased),
    ).resolves.toEqual({ kind: 'internal-error' })
  })

  test('preserves private routing creation flags across a failed first attempt', async () => {
    const body = new TextEncoder().encode('# Retry')
    const metadata = await fileMetadata({
      requestId: 'private-routing-retry',
      body,
      conversationKind: 'private_channel',
    })
    const { executeBridgeRequest } = await import('./bridge-publishing.server')

    await expect(
      executeBridgeRequest(
        db,
        authority,
        bridgeUser(),
        { ...metadata, operation: 'invalid' },
        [new File([body], 'note.md', { type: 'text/markdown' })],
        'https://artifactshare.com',
      ),
    ).resolves.toEqual({ kind: 'invalid-context' })

    await expect(
      executeBridgeRequest(
        db,
        authority,
        bridgeUser(),
        metadata,
        [new File([body], 'note.md', { type: 'text/markdown' })],
        'https://artifactshare.com',
      ),
    ).resolves.toMatchObject({
      kind: 'ok',
      result: { mappingCreated: true, projectCreated: true },
    })
  })

  test('allows an empty mapped project to be deleted after request binding', async () => {
    seedProject('project-1', 'Design')
    seedMapping('mapping-1', 'project-1', 'channel-1')
    await bindTrustedBridgeRequest(db, authority, context())

    await expect(
      deleteProjectContainer(db, 'ws1', 'project-1', {
        id: 'bot1',
        email: 'bot@bots.artifactshare.invalid',
        emailVerified: true,
      }),
    ).resolves.toBe('ok')
    expect(
      sqlite
        .prepare(
          `SELECT mapping_id FROM bridge_requests
           WHERE bridge_authority_id = 'bridge-1' AND request_id = 'request-1'`,
        )
        .get(),
    ).toEqual({ mapping_id: null })
  })

  test('narrows an existing mapping and its artifacts before requester mismatch', async () => {
    seedProject('project-1', 'Design')
    seedMapping('mapping-1', 'project-1', 'channel-1')
    sqlite
      .prepare(
        `INSERT INTO shareables (
          id, workspace_id, owner_user_id, name, artifact_kind, visibility,
          created_at, updated_at, container_id
        ) VALUES ('artifact-1', 'ws1', 'bot1', 'Draft', 'markdown_page',
          'workspace', '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z', 'project-1')`,
      )
      .run()
    await bindTrustedBridgeRequest(db, authority, context())

    const changedRequester = context({
      conversation: {
        ...context().conversation,
        kind: 'private_channel',
        privacyCheckedAt: null,
      },
      requester: {
        stableId: 'person-2',
        verifiedEmail: 'other@example.com',
        displayName: 'Other',
      },
    })
    const result = await bindTrustedBridgeRequest(
      db,
      authority,
      changedRequester,
    )

    expect(result).toEqual({ kind: 'requester-mismatch' })
    expect(
      sqlite
        .prepare(
          `SELECT privacy_ceiling FROM bridge_conversations
           WHERE id = 'mapping-1'`,
        )
        .get(),
    ).toEqual({ privacy_ceiling: 'private' })
    expect(
      sqlite
        .prepare(`SELECT visibility FROM shareables WHERE id = 'artifact-1'`)
        .get(),
    ).toEqual({ visibility: 'private' })
    const visibilityEvent = sqlite
      .prepare(
        `SELECT actor_user_id, payload FROM events
         WHERE shareable_id = 'artifact-1' AND type = 'visibility_changed'`,
      )
      .get() as { actor_user_id: string; payload: string }
    expect(visibilityEvent.actor_user_id).toBe('bot1')
    expect(JSON.parse(visibilityEvent.payload)).toEqual({
      from: 'workspace',
      to: 'private',
    })
  })

  test.each([null, 'viewer', 'manager'] as const)(
    'narrowing grants the bot access while preserving existing %s grants',
    async (role) => {
      seedProject('project-1', 'Design')
      seedMapping('mapping-1', 'project-1', 'channel-1')
      if (role) {
        sqlite
          .prepare(
            `
          INSERT INTO project_share_defaults
            (id, project_container_id, email, role, created_at, updated_at)
          VALUES ('existing', 'project-1', 'BOT@bots.artifactshare.invalid', ?,
            '2026-01-01', '2026-01-01')
        `,
          )
          .run(role)
      }
      const privateContext = context({
        conversation: { ...context().conversation, kind: 'private_channel' },
      })
      expect(
        await bindTrustedBridgeRequest(db, authority, privateContext),
      ).toMatchObject({ kind: 'ok' })
      expect(
        sqlite
          .prepare(
            "SELECT role FROM project_share_defaults WHERE project_container_id = 'project-1'",
          )
          .all(),
      ).toEqual([{ role: role ?? 'contributor' }])

      sqlite
        .prepare(
          "DELETE FROM project_share_defaults WHERE project_container_id = 'project-1'",
        )
        .run()
      expect(
        await bindTrustedBridgeRequest(db, authority, {
          ...privateContext,
          requestId: 'after-revocation',
        }),
      ).toMatchObject({ kind: 'ok' })
      expect(
        sqlite.prepare('SELECT id FROM project_share_defaults').all(),
      ).toEqual([])
    },
  )

  test('does not narrow a mapping after the bridge bot is stopped', async () => {
    seedProject('project-1', 'Design')
    seedMapping('mapping-1', 'project-1', 'channel-1')
    sqlite
      .prepare(
        `INSERT INTO shareables (
          id, workspace_id, owner_user_id, name, artifact_kind, visibility,
          created_at, updated_at, container_id
        ) VALUES ('artifact-1', 'ws1', 'bot1', 'Draft', 'markdown_page',
          'workspace', '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z', 'project-1')`,
      )
      .run()
    d1BatchHook.callback = (sqlStatements) => {
      if (
        !sqlStatements.some((statement) =>
          statement.includes('update "bridge_conversations"'),
        )
      ) {
        return
      }
      d1BatchHook.callback = null
      sqlite
        .prepare(
          `UPDATE users SET bot_stopped_at = '2026-08-26T00:00:00.000Z'
           WHERE id = 'bot1'`,
        )
        .run()
    }
    const privateContext = context({
      conversation: {
        ...context().conversation,
        kind: 'private_channel',
        privacyCheckedAt: null,
      },
    })

    await expect(
      bindTrustedBridgeRequest(db, authority, privateContext),
    ).resolves.toEqual({ kind: 'internal-error' })
    expect(
      sqlite
        .prepare(
          `SELECT privacy_ceiling FROM bridge_conversations
           WHERE id = 'mapping-1'`,
        )
        .get(),
    ).toEqual({ privacy_ceiling: 'workspace' })
    expect(
      sqlite
        .prepare(`SELECT visibility FROM shareables WHERE id = 'artifact-1'`)
        .get(),
    ).toEqual({ visibility: 'workspace' })
  })

  test('rejects aliases that resolve to different mappings', async () => {
    seedProject('project-1', 'One')
    seedProject('project-2', 'Two')
    seedMapping('mapping-1', 'project-1', 'channel-old')
    seedMapping('mapping-2', 'project-2', 'channel-1')

    const result = await bindTrustedBridgeRequest(
      db,
      authority,
      context({
        conversation: {
          ...context().conversation,
          ids: ['channel-old', 'channel-1'],
        },
      }),
    )

    expect(result).toEqual({ kind: 'conversation-identity-conflict' })
  })

  test('isolates the same conversation id in different source namespaces', async () => {
    sqlite
      .prepare(
        `INSERT INTO users (
          id, email, email_verified, name, created_at, updated_at,
          workspace_id, kind
        ) VALUES ('bot2', 'bot2@bots.artifactshare.invalid', 1, 'Second bot',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z',
          'ws1', 'bot')`,
      )
      .run()
    sqlite
      .prepare(
        `INSERT INTO workspace_members (
          workspace_id, user_id, role, status, created_at, updated_at
        ) VALUES ('ws1', 'bot2', 'member', 'active',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run()
    sqlite
      .prepare(
        `INSERT INTO agent_profiles (id, user_id, workspace_id, created_at)
         VALUES ('agent-2', 'bot2', 'ws1', '2026-01-01T00:00:00.000Z')`,
      )
      .run()
    sqlite
      .prepare(
        `INSERT INTO bridge_authorities (
          id, workspace_id, bot_user_id, agent_profile_id, source_kind,
          source_installation_id, external_workspace_id, fallback_project_id,
          created_at, updated_at
        ) VALUES ('bridge-2', 'ws1', 'bot2', 'agent-2', 'cloudflare-os',
          'install-2', 'cf-ws-1', 'fallback-1',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run()
    const privateConversation = {
      ...context().conversation,
      kind: 'private_channel' as const,
      privacyCheckedAt: null,
    }
    const first = await bindTrustedBridgeRequest(
      db,
      authority,
      context({ conversation: privateConversation }),
    )
    const secondAuthority = {
      ...authority,
      bridgeAuthorityId: 'bridge-2',
      sourceKind: 'cloudflare-os',
      sourceInstallationId: 'install-2',
      externalWorkspaceId: 'cf-ws-1',
    }
    const second = await bindTrustedBridgeRequest(
      db,
      secondAuthority,
      context({
        requestId: 'request-2',
        source: {
          kind: 'cloudflare-os',
          installationId: 'install-2',
          externalWorkspaceId: 'cf-ws-1',
        },
        conversation: privateConversation,
      }),
    )

    expect(first.kind).toBe('ok')
    expect(second.kind).toBe('ok')
    expect(
      sqlite
        .prepare(`SELECT COUNT(*) AS count FROM bridge_conversations`)
        .get(),
    ).toEqual({ count: 2 })
  })
})

describe('bridge file publishing', () => {
  test('routes publish, update, append, and visibility through the bridge publish intent', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const base = new TextEncoder().encode('# Base')
    const published = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'boundary-publish',
        body: base,
        conversationKind: 'private_channel',
      }),
      [new File([base], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return

    const replacement = new TextEncoder().encode('# Replacement')
    const updated = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'boundary-update',
        operation: 'update',
        targetArtifactId: published.result.artifact.id,
        body: replacement,
        conversationKind: 'private_channel',
      }),
      [new File([replacement], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )
    expect(updated.kind).toBe('ok')

    const addition = new TextEncoder().encode('\nMore')
    const appended = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'boundary-append',
        operation: 'append',
        targetArtifactId: published.result.artifact.id,
        body: addition,
        conversationKind: 'private_channel',
      }),
      [new File([addition], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )
    expect(appended.kind).toBe('ok')

    const visibility = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      {
        schema_version: 1,
        request_id: 'boundary-visibility',
        operation: 'set_visibility',
        requested_audience: 'private',
        target_artifact_id: published.result.artifact.id,
        source: {
          kind: 'qm',
          installation_id: 'install-1',
          external_workspace_id: 'slack-ws-1',
        },
        conversation: {
          current_id: 'channel-1',
          ids: ['channel-1'],
          kind: 'private_channel',
          name: 'design',
        },
        requester: {
          stable_id: 'person-1',
          verified_email: 'person@example.com',
        },
      },
      [],
      'https://artifactshare.com',
    )
    expect(visibility.kind).toBe('ok')

    expect(publishBoundaryCall).toHaveBeenCalledTimes(4)
    expect(
      publishBoundaryCall.mock.calls.map(([intent]) => ({
        actor: intent.actor,
        operation: (intent.bridge.metadata as { operation: string }).operation,
        idempotencyKey: intent.idempotencyKey,
      })),
    ).toEqual([
      {
        actor: expect.objectContaining({ kind: 'bridge', authority }),
        operation: 'publish',
        idempotencyKey: 'boundary-publish',
      },
      {
        actor: expect.objectContaining({ kind: 'bridge', authority }),
        operation: 'update',
        idempotencyKey: 'boundary-update',
      },
      {
        actor: expect.objectContaining({ kind: 'bridge', authority }),
        operation: 'append',
        idempotencyKey: 'boundary-append',
      },
      {
        actor: expect.objectContaining({ kind: 'bridge', authority }),
        operation: 'set_visibility',
        idempotencyKey: 'boundary-visibility',
      },
    ])
  })

  test('reports an over-quota publish as a retryable upload failure', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    sqlite
      .prepare(
        `UPDATE workspaces SET storage_used_bytes = 1099511627776 WHERE id = 'ws1'`,
      )
      .run()
    const body = new TextEncoder().encode('# Too large for quota')
    const { executeBridgeRequest } = await import('./bridge-publishing.server')

    await expect(
      executeBridgeRequest(
        db,
        authority,
        bridgeUser(),
        await fileMetadata({
          requestId: 'quota-exceeded',
          body,
          conversationKind: 'private_channel',
        }),
        [new File([body], 'note.md', { type: 'text/markdown' })],
        'https://artifactshare.com',
      ),
    ).resolves.toEqual({ kind: 'upload-failed' })
    expect(bucket.put).not.toHaveBeenCalled()
  })

  test('skips an active publication id from another workspace before staging a file', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    shareableIdQueue.push('blocked001', 'allowed001')
    sqlite
      .prepare(
        `INSERT INTO workspaces (
          id, hd, name, created_at, plan,
          storage_used_bytes, storage_updated_at
        ) VALUES ('ws-other', 'other.example', 'Other',
          '2026-08-26T00:00:00.000Z', 'free', 0,
          '2026-08-26T00:00:00.000Z')`,
      )
      .run()
    sqlite
      .prepare(
        `INSERT INTO link_publications (
          workspace_id, shareable_id, latest_published_at
        ) VALUES ('ws-other', 'blocked001', ?)`,
      )
      .run(new Date().toISOString())
    const body = new TextEncoder().encode('# Available id')
    const { executeBridgeRequest } = await import('./bridge-publishing.server')

    const result = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'active-ledger-file-id',
        body,
        conversationKind: 'private_channel',
      }),
      [new File([body], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )

    expect(result).toMatchObject({
      kind: 'ok',
      result: { artifact: { id: 'allowed001' } },
    })
    expect(
      [...bucketState.keys()].some((key) => key.includes('allowed001')),
    ).toBe(true)
    expect(
      [...bucketState.keys()].some((key) => key.includes('blocked001')),
    ).toBe(false)
    expect(
      sqlite.prepare(`SELECT id FROM shareables WHERE id = 'blocked001'`).get(),
    ).toBeUndefined()
    expect(
      sqlite
        .prepare(
          `SELECT workspace_id FROM link_publications
           WHERE shareable_id = 'blocked001'`,
        )
        .get(),
    ).toEqual({ workspace_id: 'ws-other' })
  })

  test('publishes once and replays the same completed request', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    const body = new TextEncoder().encode('# Hello')
    const sha256 = await sha256Hex(body)
    const value = {
      schema_version: 1,
      request_id: 'request-publish',
      operation: 'publish',
      requested_audience: 'private',
      title: 'Reviewed title',
      source: {
        kind: 'qm',
        installation_id: 'install-1',
        external_workspace_id: 'slack-ws-1',
      },
      conversation: {
        current_id: 'channel-1',
        ids: ['channel-1'],
        kind: 'private_channel',
        name: 'design',
      },
      requester: {
        stable_id: 'person-1',
        verified_email: 'person@example.com',
        display_name: 'Person',
      },
      content: {
        kind: 'file',
        files: [
          {
            index: 0,
            path: 'note.md',
            media_type: 'Text/Markdown',
            size: body.byteLength,
            sha256,
          },
        ],
      },
    }
    const file = new File([body], 'file-0', { type: 'text/markdown' })
    const user = {
      id: 'bot1',
      email: 'bot@bots.artifactshare.invalid',
      emailVerified: true,
      workspaceId: 'ws1',
      hd: 'example.com',
    }
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const arrayBufferSpy = vi.spyOn(file, 'arrayBuffer')

    const first = await executeBridgeRequest(
      db,
      authority,
      user,
      value,
      [file],
      'https://artifactshare.com',
      new Date('2026-08-26T00:00:30.000Z'),
    )
    expect(first).toMatchObject({
      kind: 'ok',
      result: {
        artifact: { title: 'Reviewed title' },
        project: { id: 'project-1' },
        visibility: 'private',
        replayed: false,
      },
    })
    expect(arrayBufferSpy).toHaveBeenCalledTimes(2)
    const second = await executeBridgeRequest(
      db,
      authority,
      user,
      value,
      [file],
      'https://artifactshare.com',
      new Date('2026-08-26T00:00:31.000Z'),
    )
    expect(second).toMatchObject({
      kind: 'ok',
      result: { replayed: true },
    })
    expect(
      sqlite.prepare(`SELECT COUNT(*) AS count FROM shareables`).get(),
    ).toEqual({ count: 1 })
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM bridge_conversation_ids
           WHERE bridge_authority_id = 'bridge-1'`,
        )
        .get(),
    ).toEqual({ count: 1 })
    expect(
      sqlite.prepare(`SELECT COUNT(*) AS count FROM bridge_operations`).get(),
    ).toEqual({ count: 1 })
    expect(
      sqlite
        .prepare(
          `SELECT granted_email FROM shareable_grants
           WHERE granted_email = 'person@example.com'`,
        )
        .get(),
    ).toEqual({ granted_email: 'person@example.com' })
    if (first.kind !== 'ok') return
    sqlite
      .prepare(`DELETE FROM shareables WHERE id = ?`)
      .run(first.result.artifact.id)
    expect(
      sqlite
        .prepare(
          `SELECT result_artifact_id FROM bridge_requests
           WHERE bridge_authority_id = 'bridge-1' AND request_id = 'request-publish'`,
        )
        .get(),
    ).toEqual({ result_artifact_id: first.result.artifact.id })
    await expect(
      executeBridgeRequest(
        db,
        authority,
        user,
        value,
        [file],
        'https://artifactshare.com',
        new Date('2026-08-26T00:00:33.000Z'),
      ),
    ).resolves.toEqual({ kind: 'forbidden-target' })
  })

  test('does not restore replay access after an artifact leaves bridge scope', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedProject('project-2', 'Other private project', 'private')
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    const body = new TextEncoder().encode('# Scoped')
    const metadata = await fileMetadata({
      requestId: 'replay-moved',
      body,
      conversationKind: 'private_channel',
    })
    const file = new File([body], 'note.md', { type: 'text/markdown' })
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const published = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      metadata,
      [file],
      'https://artifactshare.com',
    )
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return
    sqlite
      .prepare(`UPDATE shareables SET container_id = 'project-2' WHERE id = ?`)
      .run(published.result.artifact.id)
    sqlite
      .prepare(`DELETE FROM shareable_grants WHERE shareable_id = ?`)
      .run(published.result.artifact.id)

    await expect(
      executeBridgeRequest(
        db,
        authority,
        bridgeUser(),
        metadata,
        [file],
        'https://artifactshare.com',
      ),
    ).resolves.toEqual({ kind: 'forbidden-target' })
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM shareable_grants WHERE shareable_id = ?`,
        )
        .get(published.result.artifact.id),
    ).toEqual({ count: 0 })
  })

  test('does not delete an existing artifact when its generated id races', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    d1BatchHook.callback = (sqlStatements) => {
      if (
        !sqlStatements.some((statement) =>
          statement.includes('insert into "shareables"'),
        )
      ) {
        return
      }
      d1BatchHook.callback = null
      const stagedKey = [...bucketState.keys()][0]
      const shareableId = stagedKey?.split('/')[1]
      if (!shareableId) throw new Error('missing staged shareable id')
      sqlite
        .prepare(
          `INSERT INTO shareables (
            id, workspace_id, owner_user_id, name, artifact_kind, visibility,
            current_version_id, created_at, updated_at, container_id
          ) VALUES (?, 'ws1', 'bot1', 'Existing', 'markdown_page', 'private',
            'existing-v1', '2026-01-01T00:00:00.000Z',
            '2026-01-01T00:00:00.000Z', 'project-1')`,
        )
        .run(shareableId)
      sqlite
        .prepare(
          `INSERT INTO versions (
            id, shareable_id, artifact_kind, status, entrypoint_path, r2_key,
            size_bytes, sha256, created_by_id, created_at, published_at
          ) VALUES ('existing-v1', ?, 'markdown_page', 'published', '/note.md',
            'existing-key', 1, ?, 'bot1', '2026-01-01T00:00:00.000Z',
            '2026-01-01T00:00:00.000Z')`,
        )
        .run(shareableId, '0'.repeat(64))
    }
    const body = new TextEncoder().encode('# New')
    const { executeBridgeRequest } = await import('./bridge-publishing.server')

    await expect(
      executeBridgeRequest(
        db,
        authority,
        bridgeUser(),
        await fileMetadata({
          requestId: 'shareable-id-race',
          body,
          conversationKind: 'private_channel',
        }),
        [new File([body], 'note.md', { type: 'text/markdown' })],
        'https://artifactshare.com',
      ),
    ).resolves.toEqual({ kind: 'upload-failed' })
    expect(
      sqlite
        .prepare(
          `SELECT name, current_version_id FROM shareables
           WHERE current_version_id = 'existing-v1'`,
        )
        .get(),
    ).toEqual({ name: 'Existing', current_version_id: 'existing-v1' })
  })

  test('creates a public conversation project only with the staged publish commit', async () => {
    const body = new TextEncoder().encode('# Public')
    const sha256 = await sha256Hex(body)
    const checkedAt = new Date().toISOString()
    const value = {
      schema_version: 1,
      request_id: 'request-public',
      operation: 'publish',
      requested_audience: 'workspace',
      source: {
        kind: 'qm',
        installation_id: 'install-1',
        external_workspace_id: 'slack-ws-1',
      },
      conversation: {
        current_id: 'channel-public',
        ids: ['channel-public'],
        kind: 'public_channel',
        name: 'announcements',
        privacy_checked_at: checkedAt,
      },
      requester: {
        stable_id: 'person-1',
        verified_email: 'person@example.com',
      },
      content: {
        kind: 'file',
        files: [
          {
            index: 0,
            path: 'note.md',
            media_type: 'text/markdown',
            size: body.byteLength,
            sha256,
          },
        ],
      },
    }
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const result = await executeBridgeRequest(
      db,
      authority,
      {
        id: 'bot1',
        email: 'bot@bots.artifactshare.invalid',
        emailVerified: true,
        workspaceId: 'ws1',
        hd: 'example.com',
      },
      value,
      [new File([body], 'file-0', { type: 'text/markdown' })],
      'https://artifactshare.com',
      new Date(checkedAt),
    )

    expect(result).toMatchObject({
      kind: 'ok',
      result: {
        visibility: 'workspace',
        mappingCreated: true,
        projectCreated: true,
      },
    })
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM bridge_conversations
           WHERE bridge_authority_id = 'bridge-1'`,
        )
        .get(),
    ).toEqual({ count: 1 })
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM artifact_containers
           WHERE kind = 'project'`,
        )
        .get(),
    ).toEqual({ count: 2 })

    if (result.kind !== 'ok') return
    sqlite
      .prepare(`UPDATE shareables SET visibility = 'private' WHERE id = ?`)
      .run(result.result.artifact.id)
    const updateValue = {
      ...structuredClone(value),
      request_id: 'request-public-update',
      operation: 'update' as const,
      target_artifact_id: result.result.artifact.id,
    }
    const updated = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      updateValue,
      [new File([body], 'file-0', { type: 'text/markdown' })],
      'https://artifactshare.com',
      new Date(checkedAt),
    )
    expect(updated).toMatchObject({
      kind: 'ok',
      result: { visibility: 'workspace' },
    })
    const publishVisibilityEvent = sqlite
      .prepare(
        `SELECT actor_user_id, payload FROM events
         WHERE shareable_id = ? AND type = 'visibility_changed'`,
      )
      .get(result.result.artifact.id) as {
      actor_user_id: string
      payload: string
    }
    expect(publishVisibilityEvent.actor_user_id).toBe('bot1')
    expect(JSON.parse(publishVisibilityEvent.payload)).toEqual({
      from: 'private',
      to: 'project',
    })
    sqlite
      .prepare(
        `UPDATE bridge_conversations
         SET privacy_ceiling = 'private', privacy_epoch = 1
         WHERE bridge_authority_id = 'bridge-1'`,
      )
      .run()
    sqlite
      .prepare(
        `UPDATE artifact_containers SET base_visibility = 'private'
         WHERE id = ?`,
      )
      .run(result.result.project.id)
    sqlite
      .prepare(`UPDATE shareables SET visibility = 'private' WHERE id = ?`)
      .run(result.result.artifact.id)
    const replayed = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      value,
      [new File([body], 'file-0', { type: 'text/markdown' })],
      'https://artifactshare.com',
      new Date(checkedAt),
    )
    expect(replayed).toMatchObject({
      kind: 'ok',
      result: { visibility: 'private', replayed: true },
    })

    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', ?, 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run(result.result.project.id)
    const renamed = structuredClone(value)
    renamed.request_id = 'request-public-renamed'
    renamed.conversation.current_id = 'channel-public-new'
    renamed.conversation.ids = ['channel-public', 'channel-public-new']
    renamed.conversation.name = 'company announcements'
    renamed.conversation.privacy_checked_at = new Date().toISOString()
    const repeated = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      renamed,
      [new File([body], 'file-0', { type: 'text/markdown' })],
      'https://artifactshare.com',
      new Date(renamed.conversation.privacy_checked_at),
    )
    expect(repeated).toMatchObject({
      kind: 'ok',
      result: {
        project: { id: result.result.project.id },
        mappingCreated: false,
        projectCreated: false,
      },
    })
  })

  test('does not consume private viewer grants for workspace updates', async () => {
    seedProject('project-1', 'Design')
    seedMapping('mapping-1', 'project-1', 'channel-1')
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const firstBody = new TextEncoder().encode('# First')
    const published = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'workspace-base',
        body: firstBody,
        requestedAudience: 'workspace',
        conversationKind: 'public_channel',
      }),
      [new File([firstBody], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM shareable_grants WHERE shareable_id = ?`,
        )
        .get(published.result.artifact.id),
    ).toEqual({ count: 0 })

    const insertGrant = sqlite.prepare(
      `INSERT INTO shareable_grants (
        shareable_id, granted_email, granted_at, granted_by
      ) VALUES (?, ?, '2026-01-01T00:00:00.000Z', 'bot1')`,
    )
    for (let index = 0; index < 50; index += 1) {
      insertGrant.run(
        published.result.artifact.id,
        `viewer-${index}@example.com`,
      )
    }
    const nextBody = new TextEncoder().encode('# Second')
    const updated = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'workspace-update',
        operation: 'update',
        targetArtifactId: published.result.artifact.id,
        body: nextBody,
        requestedAudience: 'workspace',
        conversationKind: 'public_channel',
        requesterStableId: 'person-51',
        requesterEmail: 'person-51@example.com',
      }),
      [new File([nextBody], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )

    expect(updated).toMatchObject({
      kind: 'ok',
      result: { visibility: 'workspace' },
    })
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM shareable_grants WHERE shareable_id = ?`,
        )
        .get(published.result.artifact.id),
    ).toEqual({ count: 50 })
  })

  test('bounds a filename fallback title to the bridge response contract', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    const body = new TextEncoder().encode('\n')
    const fileName = `${'a'.repeat(217)}.md`
    const { executeBridgeRequest } = await import('./bridge-publishing.server')

    const result = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'long-fallback-title',
        body,
        conversationKind: 'private_channel',
        path: fileName,
        mediaType: 'text/markdown',
      }),
      [new File([body], fileName, { type: 'text/markdown' })],
      'https://artifactshare.com',
    )

    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return
    expect(result.result.artifact.title).toHaveLength(200)
  })

  test('converges concurrent first shares on one project and mapping', async () => {
    const body = new TextEncoder().encode('# Concurrent')
    const checkedAt = new Date().toISOString()
    const base = {
      schema_version: 1,
      operation: 'publish' as const,
      requested_audience: 'workspace' as const,
      source: {
        kind: 'qm',
        installation_id: 'install-1',
        external_workspace_id: 'slack-ws-1',
      },
      conversation: {
        current_id: 'channel-concurrent',
        ids: ['channel-concurrent'],
        kind: 'public_channel' as const,
        name: 'concurrent',
        privacy_checked_at: checkedAt,
      },
      requester: {
        stable_id: 'person-1',
        verified_email: 'person@example.com',
      },
      content: {
        kind: 'file' as const,
        files: [
          {
            index: 0,
            path: 'note.md',
            media_type: 'text/markdown',
            size: body.byteLength,
            sha256: await sha256Hex(body),
          },
        ],
      },
    }
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const results = await Promise.all(
      ['concurrent-1', 'concurrent-2'].map((requestId) =>
        executeBridgeRequest(
          db,
          authority,
          bridgeUser(),
          { ...base, request_id: requestId },
          [new File([body], 'file-0', { type: 'text/markdown' })],
          'https://artifactshare.com',
          new Date(checkedAt),
        ),
      ),
    )

    expect(results.every((result) => result.kind === 'ok')).toBe(true)
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM bridge_conversations
           WHERE bridge_authority_id = 'bridge-1'`,
        )
        .get(),
    ).toEqual({ count: 1 })
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM artifact_containers
           WHERE kind = 'project'`,
        )
        .get(),
    ).toEqual({ count: 2 })
  })

  test('cleans its staged file when another lease generation completes first', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    sqlite
      .prepare(
        `INSERT INTO shareables (
          id, workspace_id, owner_user_id, name, artifact_kind, visibility,
          current_version_id, created_at, updated_at, container_id,
          created_by_agent_profile_id
        ) VALUES ('winner', 'ws1', 'bot1', 'Winner', 'markdown_page',
          'private', 'winner-v1', '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z', 'project-1', 'agent-1')`,
      )
      .run()
    sqlite
      .prepare(
        `INSERT INTO versions (
          id, shareable_id, artifact_kind, status, entrypoint_path, r2_key,
          size_bytes, sha256, created_by_id, created_at, published_at
        ) VALUES ('winner-v1', 'winner', 'markdown_page', 'published',
          '/note.md', 'winner-key', 1, ?, 'bot1',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run('0'.repeat(64))
    sqlite
      .prepare(
        `INSERT INTO shareable_grants (
          shareable_id, granted_email, granted_at, granted_by
        ) VALUES ('winner', 'person@example.com',
          '2026-01-01T00:00:00.000Z', 'bot1')`,
      )
      .run()
    bucket.put.mockImplementationOnce(async (key, body) => {
      bucketState.set(key, new Uint8Array(body as ArrayBuffer))
      sqlite
        .prepare(
          `INSERT INTO bridge_operations (
            id, bridge_authority_id, request_id, lease_generation, operation,
            requester_stable_id, requester_verified_email, artifact_id,
            version_id, created_at
          )
          SELECT 'winner-operation', bridge_authority_id, request_id,
            lease_generation, 'publish', requester_stable_id,
            requester_verified_email, 'winner', 'winner-v1',
            '2026-01-01T00:00:00.000Z'
          FROM bridge_requests
          WHERE bridge_authority_id = 'bridge-1'
            AND request_id = 'lease-loser'`,
        )
        .run()
      sqlite
        .prepare(
          `UPDATE bridge_requests
           SET status = 'completed', result_artifact_id = 'winner',
             result_version_id = 'winner-v1'
           WHERE bridge_authority_id = 'bridge-1'
             AND request_id = 'lease-loser'`,
        )
        .run()
    })
    const body = new TextEncoder().encode('# Losing generation')
    const { executeBridgeRequest } = await import('./bridge-publishing.server')

    const result = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'lease-loser',
        body,
        conversationKind: 'private_channel',
      }),
      [new File([body], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )

    expect(result).toMatchObject({
      kind: 'ok',
      result: { artifact: { id: 'winner' }, replayed: true },
    })
    expect(bucketState.size).toBe(0)
    expect(
      sqlite
        .prepare(`SELECT storage_used_bytes FROM workspaces WHERE id = 'ws1'`)
        .get(),
    ).toEqual({ storage_used_bytes: 1024 })
  })

  test('cleans staged storage when destination revalidation throws', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    const before = sqlite
      .prepare(`SELECT storage_used_bytes FROM workspaces WHERE id = 'ws1'`)
      .get()
    bucketPutHook.callback = () => {
      bucketPutHook.callback = null
      vi.spyOn(db, 'selectFrom').mockImplementationOnce(() => {
        throw new Error('D1 unavailable')
      })
    }
    const body = new TextEncoder().encode('# Retry after D1 recovers')
    const { executeBridgeRequest } = await import('./bridge-publishing.server')

    const result = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'post-stage-failure',
        body,
        conversationKind: 'private_channel',
      }),
      [new File([body], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )

    expect(result).toEqual({ kind: 'internal-error' })
    expect(bucketState.size).toBe(0)
    expect(
      sqlite
        .prepare(`SELECT storage_used_bytes FROM workspaces WHERE id = 'ws1'`)
        .get(),
    ).toEqual(before)
  })

  test('preserves bridge success and notification when the post-commit pruning read fails', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const firstBody = new TextEncoder().encode('# First')
    const first = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'post-commit-read-base',
        body: firstBody,
        conversationKind: 'private_channel',
      }),
      [new File([firstBody], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )
    expect(first.kind).toBe('ok')
    if (first.kind !== 'ok') return
    const nextBody = new TextEncoder().encode('# Second')
    d1BatchHook.callback = (sqlStatements) => {
      if (
        !sqlStatements.some((statement) =>
          statement.includes('bridge_operations'),
        )
      ) {
        return
      }
      d1BatchHook.callback = null
      vi.spyOn(db, 'selectFrom').mockImplementationOnce(() => {
        throw new Error('D1 unavailable after commit')
      })
    }

    const result = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'post-commit-read-update',
        operation: 'update',
        targetArtifactId: first.result.artifact.id,
        body: nextBody,
        conversationKind: 'private_channel',
      }),
      [new File([nextBody], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )

    expect(result).toMatchObject({
      kind: 'ok',
      result: { artifact: { id: first.result.artifact.id }, replayed: false },
    })
    const current = sqlite
      .prepare(`SELECT current_version_id FROM shareables WHERE id = ?`)
      .get(first.result.artifact.id) as { current_version_id: string }
    expect(current.current_version_id).not.toBe(first.result.versionId)
    expect(notifyVersionChanged).toHaveBeenLastCalledWith(
      current.current_version_id,
    )
    expect(bucketState.size).toBe(2)
  })

  test('preserves the committed version and notification when the result read fails after commit', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const firstBody = new TextEncoder().encode('# First')
    const first = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'post-commit-read-base',
        body: firstBody,
        conversationKind: 'private_channel',
      }),
      [new File([firstBody], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )
    expect(first.kind).toBe('ok')
    if (first.kind !== 'ok') return
    const nextBody = new TextEncoder().encode('# Second')
    d1BatchHook.callback = (sqlStatements) => {
      if (
        !sqlStatements.some((statement) =>
          statement.includes('bridge_operations'),
        )
      ) {
        return
      }
      d1BatchHook.callback = null
      const selectFrom = db.selectFrom.bind(db)
      vi.spyOn(db, 'selectFrom').mockImplementation((...args) => {
        if (args[0] === 'bridge_requests as request') {
          throw new Error('D1 unavailable after commit')
        }
        return selectFrom(...args)
      })
    }

    const result = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'post-commit-read-update',
        operation: 'update',
        targetArtifactId: first.result.artifact.id,
        body: nextBody,
        conversationKind: 'private_channel',
      }),
      [new File([nextBody], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )

    expect(result).toEqual({ kind: 'internal-error' })
    const current = sqlite
      .prepare(`SELECT current_version_id FROM shareables WHERE id = ?`)
      .get(first.result.artifact.id) as { current_version_id: string }
    expect(current.current_version_id).not.toBe(first.result.versionId)
    expect(notifyVersionChanged).toHaveBeenLastCalledWith(
      current.current_version_id,
    )
    expect(bucketState.size).toBe(2)
  })

  test.each([
    [null, false],
    [1, false],
    [1, true],
  ] as const)(
    'updates a bridge-created artifact with retention %s (pruning failure: %s) without changing its URL',
    async (retain, failPruning) => {
      seedProject('project-1', 'Private design', 'private')
      sqlite
        .prepare(
          `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
        )
        .run()
      seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
      const { executeBridgeRequest } =
        await import('./bridge-publishing.server')
      const user = bridgeUser()
      const firstBody = new TextEncoder().encode('# First')
      const first = await executeBridgeRequest(
        db,
        authority,
        user,
        await fileMetadata({
          requestId: 'publish-first',
          body: firstBody,
          conversationKind: 'private_channel',
        }),
        [new File([firstBody], 'file-0', { type: 'text/markdown' })],
        'https://artifactshare.com',
      )
      expect(first.kind).toBe('ok')
      if (first.kind !== 'ok') return

      const [firstKey] = bucketState.keys()
      sqlite
        .prepare('UPDATE shareables SET retain_versions = ? WHERE id = ?')
        .run(retain, first.result.artifact.id)
      if (failPruning)
        sqlite.exec(
          "CREATE TRIGGER fail_retention BEFORE DELETE ON versions BEGIN SELECT RAISE(ABORT, 'prune failed'); END",
        )
      const nextBody = new TextEncoder().encode('# Second')
      const updated = await executeBridgeRequest(
        db,
        authority,
        user,
        await fileMetadata({
          requestId: 'update-second',
          operation: 'update',
          targetArtifactId: first.result.artifact.id,
          body: nextBody,
          conversationKind: 'private_channel',
        }),
        [new File([nextBody], 'file-0', { type: 'text/markdown' })],
        'https://artifactshare.com',
      )
      expect(updated).toMatchObject({
        kind: 'ok',
        result: { artifact: { id: first.result.artifact.id }, replayed: false },
      })
      expect(notifyVersionChanged).toHaveBeenLastCalledWith(
        updated.kind === 'ok' ? updated.result.versionId : 'unreachable',
      )
      expect(
        sqlite
          .prepare(
            `SELECT COUNT(*) AS count FROM versions WHERE shareable_id = ?`,
          )
          .get(first.result.artifact.id),
      ).toEqual({ count: failPruning ? 2 : (retain ?? 2) })
      expect(bucketState.size).toBe(failPruning ? 2 : (retain ?? 2))
      if (retain === 1 && !failPruning) {
        expect(bucket.delete).toHaveBeenCalledExactlyOnceWith([firstKey])
        expect(bucketState.has(firstKey!)).toBe(false)
        expect([...bucketState.values()]).toEqual([nextBody])
        expect(
          sqlite
            .prepare('SELECT id FROM versions WHERE id = ?')
            .get(first.result.versionId),
        ).toBeUndefined()
        expect(
          sqlite
            .prepare('SELECT id FROM bridge_operations WHERE request_id = ?')
            .get('publish-first'),
        ).toBeUndefined()
        const puts = bucket.put.mock.calls.length
        const replay = await executeBridgeRequest(
          db,
          authority,
          user,
          await fileMetadata({
            requestId: 'publish-first',
            body: firstBody,
            conversationKind: 'private_channel',
          }),
          [new File([firstBody], 'file-0', { type: 'text/markdown' })],
          'https://artifactshare.com',
        )
        expect(replay).toMatchObject({
          kind: 'ok',
          result: {
            artifact: { id: first.result.artifact.id },
            versionId: first.result.versionId,
            replayed: true,
          },
        })
        expect(bucket.put).toHaveBeenCalledTimes(puts)
      }
      expect(
        sqlite
          .prepare(
            'SELECT MAX(number) AS number FROM versions WHERE shareable_id = ?',
          )
          .get(first.result.artifact.id),
      ).toEqual({ number: 2 })
    },
  )

  test('does not commit a channel update after the bridge bot is stopped', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const firstBody = new TextEncoder().encode('# First')
    const first = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'stop-race-base',
        body: firstBody,
        conversationKind: 'private_channel',
      }),
      [new File([firstBody], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )
    expect(first.kind).toBe('ok')
    if (first.kind !== 'ok') return
    const originalVersionId = first.result.versionId
    d1BatchHook.callback = (sqlStatements) => {
      if (!sqlStatements.some((statement) => statement.includes('versions'))) {
        return
      }
      d1BatchHook.callback = null
      sqlite
        .prepare(
          `UPDATE users SET bot_stopped_at = '2026-08-26T00:00:00.000Z'
           WHERE id = 'bot1'`,
        )
        .run()
    }
    const nextBody = new TextEncoder().encode('# Second')

    const updated = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'stop-race-update',
        operation: 'update',
        targetArtifactId: first.result.artifact.id,
        body: nextBody,
        conversationKind: 'private_channel',
      }),
      [new File([nextBody], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )

    expect(updated).toEqual({ kind: 'upload-failed' })
    expect(
      sqlite
        .prepare(`SELECT current_version_id FROM shareables WHERE id = ?`)
        .get(first.result.artifact.id),
    ).toEqual({ current_version_id: originalVersionId })
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM versions WHERE shareable_id = ?`,
        )
        .get(first.result.artifact.id),
    ).toEqual({ count: 1 })
  })

  test('does not commit a channel update after fallback archival', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const firstBody = new TextEncoder().encode('# First')
    const first = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'fallback-race-base',
        body: firstBody,
        conversationKind: 'private_channel',
      }),
      [new File([firstBody], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )
    expect(first.kind).toBe('ok')
    if (first.kind !== 'ok') return
    const originalVersionId = first.result.versionId
    d1BatchHook.callback = (sqlStatements) => {
      if (!sqlStatements.some((statement) => statement.includes('versions'))) {
        return
      }
      d1BatchHook.callback = null
      sqlite
        .prepare(
          `UPDATE artifact_containers
           SET archived_at = '2026-08-26T00:00:00.000Z'
           WHERE id = 'fallback-1'`,
        )
        .run()
    }
    const nextBody = new TextEncoder().encode('# Second')

    const updated = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'fallback-race-update',
        operation: 'update',
        targetArtifactId: first.result.artifact.id,
        body: nextBody,
        conversationKind: 'private_channel',
      }),
      [new File([nextBody], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )

    expect(updated).toEqual({ kind: 'upload-failed' })
    expect(
      sqlite
        .prepare(`SELECT current_version_id FROM shareables WHERE id = ?`)
        .get(first.result.artifact.id),
    ).toEqual({ current_version_id: originalVersionId })
  })

  test('keeps the committed version intact when the requester grant limit is reached', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const firstBody = new TextEncoder().encode('# First')
    const first = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'grant-limit-base',
        body: firstBody,
        conversationKind: 'private_channel',
      }),
      [new File([firstBody], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )
    expect(first.kind).toBe('ok')
    if (first.kind !== 'ok') return
    const originalVersionId = first.result.versionId
    const insertGrant = sqlite.prepare(
      `INSERT INTO shareable_grants (
        shareable_id, granted_email, granted_at, granted_by
      ) VALUES (?, ?, '2026-01-01T00:00:00.000Z', 'bot1')`,
    )
    for (let index = 0; index < 49; index += 1) {
      insertGrant.run(first.result.artifact.id, `viewer-${index}@example.com`)
    }
    const nextBody = new TextEncoder().encode('# Second')
    const updated = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'grant-limit-update',
        operation: 'update',
        targetArtifactId: first.result.artifact.id,
        body: nextBody,
        conversationKind: 'private_channel',
        requesterStableId: 'person-2',
        requesterEmail: 'person-2@example.com',
      }),
      [new File([nextBody], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )

    expect(updated).toEqual({ kind: 'artifact-viewer-limit-reached' })
    expect(
      sqlite
        .prepare(`SELECT current_version_id FROM shareables WHERE id = ?`)
        .get(first.result.artifact.id),
    ).toEqual({ current_version_id: originalVersionId })
    expect(bucketState.size).toBe(1)
  })

  test('recognizes a legacy mixed-case requester grant at the viewer limit', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const firstBody = new TextEncoder().encode('# First')
    const first = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'mixed-case-base',
        body: firstBody,
        conversationKind: 'private_channel',
      }),
      [new File([firstBody], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )
    expect(first.kind).toBe('ok')
    if (first.kind !== 'ok') return
    sqlite
      .prepare(
        `UPDATE shareable_grants SET granted_email = 'Person@Example.com'
         WHERE shareable_id = ? AND granted_email = 'person@example.com'`,
      )
      .run(first.result.artifact.id)
    const insertGrant = sqlite.prepare(
      `INSERT INTO shareable_grants (
        shareable_id, granted_email, granted_at, granted_by
      ) VALUES (?, ?, '2026-01-01T00:00:00.000Z', 'bot1')`,
    )
    for (let index = 0; index < 49; index += 1) {
      insertGrant.run(first.result.artifact.id, `viewer-${index}@example.com`)
    }
    const nextBody = new TextEncoder().encode('# Second')
    const updated = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'mixed-case-update',
        operation: 'update',
        targetArtifactId: first.result.artifact.id,
        body: nextBody,
        conversationKind: 'private_channel',
      }),
      [new File([nextBody], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )

    expect(updated.kind).toBe('ok')
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM shareable_grants
           WHERE shareable_id = ? AND lower(granted_email) = 'person@example.com'`,
        )
        .get(first.result.artifact.id),
    ).toEqual({ count: 1 })
  })

  test('appends after multibyte HTML content without corrupting UTF-8', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const firstBody = new Uint8Array([
      0xef,
      0xbb,
      0xbf,
      ...new TextEncoder().encode('<html><body><p>日本語</p></body></html>'),
    ])
    const published = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'append-base',
        body: firstBody,
        conversationKind: 'private_channel',
        path: 'index.html',
        mediaType: 'text/html',
      }),
      [new File([firstBody], 'index.html', { type: 'text/html' })],
      'https://artifactshare.com',
    )
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return
    const addition = new TextEncoder().encode('<p>追記</p>')
    const appended = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'append-next',
        operation: 'append',
        targetArtifactId: published.result.artifact.id,
        body: addition,
        conversationKind: 'private_channel',
        path: 'append.html',
        mediaType: 'text/html',
      }),
      [new File([addition], 'append.html', { type: 'text/html' })],
      'https://artifactshare.com',
    )
    expect(appended).toMatchObject({
      kind: 'ok',
      result: { artifact: { id: published.result.artifact.id } },
    })
    const current = sqlite
      .prepare(
        `SELECT versions.r2_key
         FROM shareables JOIN versions ON versions.id = shareables.current_version_id
         WHERE shareables.id = ?`,
      )
      .get(published.result.artifact.id) as { r2_key: string }
    expect(new TextDecoder().decode(bucketState.get(current.r2_key))).toBe(
      '<html><body><p>日本語</p><p>追記</p></body></html>',
    )
    expect(bucketState.get(current.r2_key)?.slice(0, 3)).toEqual(
      new Uint8Array([0xef, 0xbb, 0xbf]),
    )
  })

  test('rejects an oversized append before loading the stored body', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const body = new TextEncoder().encode('# Base')
    const published = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'append-limit-base',
        body,
        conversationKind: 'private_channel',
      }),
      [new File([body], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return
    sqlite
      .prepare(
        `UPDATE versions SET size_bytes = 26214400
         WHERE id = (SELECT current_version_id FROM shareables WHERE id = ?)`,
      )
      .run(published.result.artifact.id)
    bucket.get.mockClear()
    const addition = new TextEncoder().encode('x')
    const appended = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'append-limit-next',
        operation: 'append',
        targetArtifactId: published.result.artifact.id,
        body: addition,
        conversationKind: 'private_channel',
      }),
      [new File([addition], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )

    expect(appended).toEqual({ kind: 'payload-too-large' })
    expect(bucket.get).not.toHaveBeenCalled()
  })

  test('promotes a requester-owned DM draft on the same URL', async () => {
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const user = bridgeUser()
    const body = new TextEncoder().encode('# DM draft')
    const publishMetadata = await fileMetadata({
      requestId: 'dm-publish',
      body,
      conversationKind: 'dm',
      conversationId: 'dm-1',
    })
    const published = await executeBridgeRequest(
      db,
      authority,
      user,
      publishMetadata,
      [new File([body], 'file-0', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )
    expect(published).toMatchObject({
      kind: 'ok',
      result: { visibility: 'private', project: { id: 'fallback-1' } },
    })
    if (published.kind !== 'ok') return
    sqlite
      .prepare(`UPDATE shareables SET visibility = 'workspace' WHERE id = ?`)
      .run(published.result.artifact.id)
    await expect(
      executeBridgeRequest(
        db,
        authority,
        user,
        publishMetadata,
        [new File([body], 'file-0', { type: 'text/markdown' })],
        'https://artifactshare.com',
      ),
    ).resolves.toEqual({ kind: 'forbidden-target' })
    const visibilityMetadata = {
      schema_version: 1,
      request_id: 'dm-promote',
      operation: 'set_visibility',
      requested_audience: 'workspace',
      target_artifact_id: published.result.artifact.id,
      source: {
        kind: 'qm',
        installation_id: 'install-1',
        external_workspace_id: 'slack-ws-1',
      },
      conversation: {
        current_id: 'dm-1',
        ids: ['dm-1'],
        kind: 'dm',
      },
      requester: {
        stable_id: 'person-1',
        verified_email: 'person@example.com',
      },
    }
    const promoted = await executeBridgeRequest(
      db,
      authority,
      user,
      visibilityMetadata,
      [],
      'https://artifactshare.com',
    )
    expect(promoted).toMatchObject({
      kind: 'ok',
      result: {
        artifact: { id: published.result.artifact.id },
        visibility: 'workspace',
        versionId: null,
      },
    })
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM events
           WHERE shareable_id = ? AND type = 'visibility_changed'`,
        )
        .get(published.result.artifact.id),
    ).toEqual({ count: 0 })

    const privateMetadata = {
      ...visibilityMetadata,
      request_id: 'dm-private',
      requested_audience: 'private' as const,
    }
    const madePrivate = await executeBridgeRequest(
      db,
      authority,
      user,
      privateMetadata,
      [],
      'https://artifactshare.com',
    )
    expect(madePrivate).toMatchObject({
      kind: 'ok',
      result: { visibility: 'private' },
    })
    const event = sqlite
      .prepare(
        `SELECT actor_user_id, payload FROM events
         WHERE shareable_id = ? AND type = 'visibility_changed'`,
      )
      .get(published.result.artifact.id) as {
      actor_user_id: string
      payload: string
    }
    expect(event.actor_user_id).toBe('bot1')
    expect(JSON.parse(event.payload)).toEqual({
      from: 'workspace',
      to: 'private',
    })
  })

  test('does not complete a private visibility change without requester access', async () => {
    seedProject('project-1', 'Design')
    seedMapping('mapping-1', 'project-1', 'channel-1')
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const body = new TextEncoder().encode('# Workspace artifact')
    const published = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      await fileMetadata({
        requestId: 'visibility-cap-base',
        body,
        requestedAudience: 'workspace',
        conversationKind: 'public_channel',
      }),
      [new File([body], 'note.md', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return
    const insertGrant = sqlite.prepare(
      `INSERT INTO shareable_grants (
        shareable_id, granted_email, granted_at, granted_by
      ) VALUES (?, ?, '2026-01-01T00:00:00.000Z', 'bot1')`,
    )
    for (let index = 0; index < 50; index += 1) {
      insertGrant.run(
        published.result.artifact.id,
        `viewer-${index}@example.com`,
      )
    }
    const changed = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      {
        schema_version: 1,
        request_id: 'visibility-cap-private',
        operation: 'set_visibility',
        requested_audience: 'private',
        target_artifact_id: published.result.artifact.id,
        source: {
          kind: 'qm',
          installation_id: 'install-1',
          external_workspace_id: 'slack-ws-1',
        },
        conversation: {
          current_id: 'channel-1',
          ids: ['channel-1'],
          kind: 'public_channel',
          name: 'design',
          privacy_checked_at: new Date().toISOString(),
        },
        requester: {
          stable_id: 'person-2',
          verified_email: 'person-2@example.com',
        },
      },
      [],
      'https://artifactshare.com',
    )

    expect(changed).toEqual({ kind: 'artifact-viewer-limit-reached' })
    expect(
      sqlite
        .prepare(`SELECT visibility FROM shareables WHERE id = ?`)
        .get(published.result.artifact.id),
    ).toEqual({ visibility: 'project' })
    expect(
      sqlite
        .prepare(
          `SELECT status FROM bridge_requests
           WHERE bridge_authority_id = 'bridge-1'
             AND request_id = 'visibility-cap-private'`,
        )
        .get(),
    ).toEqual({ status: 'binding' })
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count FROM events
           WHERE shareable_id = ? AND type = 'visibility_changed'`,
        )
        .get(published.result.artifact.id),
    ).toEqual({ count: 0 })
  })

  test('skips an active publication id before staging a static site', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    shareableIdQueue.push('blocked001', 'allowed001')
    sqlite
      .prepare(
        `INSERT INTO link_publications (
          workspace_id, shareable_id, latest_published_at
        ) VALUES ('ws1', 'blocked001', ?)`,
      )
      .run(new Date().toISOString())
    const body = new TextEncoder().encode('<title>Available site</title>')
    const metadata = await fileMetadata({
      requestId: 'active-ledger-static-id',
      body,
      conversationKind: 'private_channel',
      path: 'index.html',
      mediaType: 'text/html',
    })
    metadata.content.kind = 'static_site'
    const { executeBridgeRequest } = await import('./bridge-publishing.server')

    const result = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      metadata,
      [new File([body], 'index.html', { type: 'text/html' })],
      'https://artifactshare.com',
    )

    expect(result).toMatchObject({
      kind: 'ok',
      result: { artifact: { id: 'allowed001' } },
    })
    expect(
      [...bucketState.keys()].some((key) => key.includes('allowed001')),
    ).toBe(true)
    expect(
      [...bucketState.keys()].some((key) => key.includes('blocked001')),
    ).toBe(false)
    expect(
      sqlite.prepare(`SELECT id FROM shareables WHERE id = 'blocked001'`).get(),
    ).toBeUndefined()
    expect(
      sqlite
        .prepare(
          `SELECT workspace_id FROM link_publications
           WHERE shareable_id = 'blocked001'`,
        )
        .get(),
    ).toEqual({ workspace_id: 'ws1' })
  })

  test('publishes a static-site bundle with one immutable bridge operation', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    const html = new TextEncoder().encode('<title>Site</title><h1>Hello</h1>')
    const bundle = [
      { path: 'index.html', mediaType: 'text/html', body: html },
      {
        path: '.DS_Store',
        mediaType: 'application/octet-stream',
        body: new Uint8Array([1, 2, 3]),
      },
      ...Array.from({ length: 11 }, (_, index) => ({
        path: `styles-${index}.css`,
        mediaType: 'text/css',
        body: new TextEncoder().encode(`.item-${index} { color: red }`),
      })),
    ]
    const metadata = {
      schema_version: 1,
      request_id: 'static-publish',
      operation: 'publish',
      requested_audience: 'private',
      source: {
        kind: 'qm',
        installation_id: 'install-1',
        external_workspace_id: 'slack-ws-1',
      },
      conversation: {
        current_id: 'channel-1',
        ids: ['channel-1'],
        kind: 'private_channel',
      },
      requester: {
        stable_id: 'person-1',
        verified_email: 'person@example.com',
      },
      content: {
        kind: 'static_site',
        files: await Promise.all(
          bundle.map(async (file, index) => ({
            index,
            path: file.path,
            media_type: file.mediaType,
            size: file.body.byteLength,
            sha256: await sha256Hex(file.body),
          })),
        ),
      },
    }
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const result = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      metadata,
      bundle.map(
        (file) => new File([file.body], file.path, { type: file.mediaType }),
      ),
      'https://artifactshare.com',
    )

    expect(result).toMatchObject({
      kind: 'ok',
      result: { artifact: { title: 'Site' }, visibility: 'private' },
    })
    expect(
      sqlite.prepare(`SELECT artifact_kind FROM shareables`).get(),
    ).toEqual({ artifact_kind: 'static_site' })
    expect(
      sqlite.prepare(`SELECT COUNT(*) AS count FROM version_files`).get(),
    ).toEqual({ count: 12 })
    if (result.kind !== 'ok') return
    const fileBody = new TextEncoder().encode('# Replacement')
    await expect(
      executeBridgeRequest(
        db,
        authority,
        bridgeUser(),
        await fileMetadata({
          requestId: 'static-file-update',
          operation: 'update',
          targetArtifactId: result.result.artifact.id,
          body: fileBody,
          conversationKind: 'private_channel',
        }),
        [new File([fileBody], 'note.md', { type: 'text/markdown' })],
        'https://artifactshare.com',
      ),
    ).resolves.toEqual({ kind: 'forbidden-target' })
    expect(
      sqlite.prepare(`SELECT artifact_kind FROM shareables`).get(),
    ).toEqual({ artifact_kind: 'static_site' })
  })

  test('waits for every static-site write before cleaning up a failed stage', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    const html = new TextEncoder().encode('<h1>Hello</h1>')
    const css = new TextEncoder().encode('body { color: red }')
    const bundle = [
      { path: 'index.html', mediaType: 'text/html', body: html },
      { path: 'style.css', mediaType: 'text/css', body: css },
    ]
    const metadata = {
      schema_version: 1,
      request_id: 'static-write-failure',
      operation: 'publish',
      requested_audience: 'private',
      source: {
        kind: 'qm',
        installation_id: 'install-1',
        external_workspace_id: 'slack-ws-1',
      },
      conversation: {
        current_id: 'channel-1',
        ids: ['channel-1'],
        kind: 'private_channel',
      },
      requester: {
        stable_id: 'person-1',
        verified_email: 'person@example.com',
      },
      content: {
        kind: 'static_site',
        files: await Promise.all(
          bundle.map(async (file, index) => ({
            index,
            path: file.path,
            media_type: file.mediaType,
            size: file.body.byteLength,
            sha256: await sha256Hex(file.body),
          })),
        ),
      },
    }
    let finishSlowWrite: (() => void) | undefined
    const slowWrite = new Promise<void>((resolve) => {
      finishSlowWrite = resolve
    })
    bucket.put
      .mockRejectedValueOnce(new Error('write failed'))
      .mockImplementationOnce(() => slowWrite)
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const pending = executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      metadata,
      bundle.map(
        (file) => new File([file.body], file.path, { type: file.mediaType }),
      ),
      'https://artifactshare.com',
    )
    await vi.waitFor(() => expect(bucket.put).toHaveBeenCalledTimes(2))
    expect(bucket.list).not.toHaveBeenCalled()

    finishSlowWrite?.()
    await expect(pending).resolves.toEqual({ kind: 'upload-failed' })
    expect(bucket.list).toHaveBeenCalled()
  })

  test('uses the narrowed mapping at final commit instead of stale public context', async () => {
    seedProject('project-1', 'Design')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1')
    const body = new TextEncoder().encode('# Race')
    const checkedAt = new Date().toISOString()
    bucket.put.mockImplementationOnce(async () => {
      sqlite
        .prepare(
          `UPDATE bridge_conversations
           SET privacy_ceiling = 'private', privacy_epoch = 1
           WHERE id = 'mapping-1'`,
        )
        .run()
      sqlite
        .prepare(
          `UPDATE artifact_containers SET base_visibility = 'private'
           WHERE id = 'project-1'`,
        )
        .run()
    })
    const privateMetadata = await fileMetadata({
      requestId: 'privacy-race',
      body,
      conversationKind: 'private_channel',
    })
    const metadata = {
      ...privateMetadata,
      requested_audience: 'workspace' as const,
      conversation: {
        ...privateMetadata.conversation,
        kind: 'public_channel' as const,
        privacy_checked_at: checkedAt,
      },
    }
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const result = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      metadata,
      [new File([body], 'file-0', { type: 'text/markdown' })],
      'https://artifactshare.com',
      new Date(checkedAt),
    )
    expect(result).toMatchObject({
      kind: 'ok',
      result: { visibility: 'private' },
    })
  })

  test('denies a manually created artifact and releases the failed lease', async () => {
    seedProject('project-1', 'Private design', 'private')
    sqlite
      .prepare(
        `INSERT INTO project_share_defaults
      (id, project_container_id, email, role, created_at, updated_at)
      VALUES ('bot-placement', 'project-1', 'bot@bots.artifactshare.invalid',
        'contributor', '2026-01-01', '2026-01-01')`,
      )
      .run()
    seedMapping('mapping-1', 'project-1', 'channel-1', 'private')
    sqlite
      .prepare(
        `INSERT INTO shareables (
          id, workspace_id, owner_user_id, name, artifact_kind, visibility,
          current_version_id, created_at, updated_at, container_id,
          created_by_agent_profile_id
        ) VALUES ('manual-1', 'ws1', 'bot1', 'Manual', 'markdown_page',
          'private', 'manual-v1', '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z', 'project-1', 'agent-1')`,
      )
      .run()
    sqlite
      .prepare(
        `INSERT INTO versions (
          id, shareable_id, artifact_kind, status, entrypoint_path, r2_key,
          size_bytes, sha256, created_by_id, created_at, published_at
        ) VALUES ('manual-v1', 'manual-1', 'markdown_page', 'published',
          '/note.md', 'manual/key', 1, 'sha', 'bot1',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run()
    const body = new TextEncoder().encode('# Changed')
    const metadata = await fileMetadata({
      requestId: 'manual-update',
      operation: 'update',
      targetArtifactId: 'manual-1',
      body,
      conversationKind: 'private_channel',
    })
    const { executeBridgeRequest } = await import('./bridge-publishing.server')
    const first = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      metadata,
      [new File([body], 'file-0', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )
    const second = await executeBridgeRequest(
      db,
      authority,
      bridgeUser(),
      metadata,
      [new File([body], 'file-0', { type: 'text/markdown' })],
      'https://artifactshare.com',
    )
    expect(first).toEqual({ kind: 'forbidden-target' })
    expect(second).toEqual({ kind: 'forbidden-target' })
    expect(
      sqlite
        .prepare(
          `SELECT status, stable_digest FROM bridge_requests
           WHERE request_id = 'manual-update'`,
        )
        .get(),
    ).toEqual({ status: 'binding', stable_digest: null })
  })
})

async function sha256Hex(bytes: Uint8Array) {
  const digest = await crypto.subtle.digest(
    'SHA-256',
    new Uint8Array(bytes).buffer,
  )
  return [...new Uint8Array(digest)]
    .map((byte) => byte.toString(16).padStart(2, '0'))
    .join('')
}

function bridgeUser() {
  return {
    id: 'bot1',
    email: 'bot@bots.artifactshare.invalid',
    emailVerified: true,
    workspaceId: 'ws1',
    hd: 'example.com',
  }
}

async function fileMetadata(input: {
  requestId: string
  body: Uint8Array
  operation?: 'publish' | 'update' | 'append'
  targetArtifactId?: string
  conversationKind: 'public_channel' | 'private_channel' | 'dm'
  requestedAudience?: 'workspace' | 'private'
  conversationId?: string
  path?: string
  mediaType?: string
  requesterStableId?: string
  requesterEmail?: string
}) {
  const conversationId = input.conversationId ?? 'channel-1'
  return {
    schema_version: 1,
    request_id: input.requestId,
    operation: input.operation ?? 'publish',
    requested_audience: input.requestedAudience ?? 'private',
    ...(input.targetArtifactId
      ? { target_artifact_id: input.targetArtifactId }
      : {}),
    source: {
      kind: 'qm',
      installation_id: 'install-1',
      external_workspace_id: 'slack-ws-1',
    },
    conversation: {
      current_id: conversationId,
      ids: [conversationId],
      kind: input.conversationKind,
      ...(input.conversationKind === 'public_channel'
        ? { privacy_checked_at: new Date().toISOString() }
        : {}),
    },
    requester: {
      stable_id: input.requesterStableId ?? 'person-1',
      verified_email: input.requesterEmail ?? 'person@example.com',
    },
    content: {
      kind: 'file',
      files: [
        {
          index: 0,
          path: input.path ?? 'note.md',
          media_type: input.mediaType ?? 'text/markdown',
          size: input.body.byteLength,
          sha256: await sha256Hex(input.body),
        },
      ],
    },
  }
}
