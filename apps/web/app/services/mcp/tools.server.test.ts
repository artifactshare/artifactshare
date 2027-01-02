import { env } from 'cloudflare:workers'
import { artifactIdFromResourceUri } from './artifact-resource.server'
import { McpServer } from '@modelcontextprotocol/server'
import type { z } from 'zod'
import type { DatabaseSync } from 'node:sqlite'
import type { Kysely } from 'kysely'
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  onTestFinished,
  test,
  vi,
} from 'vitest'
import type { BillingPlan } from '~/lib/billing-prices'
import { createD1BatchFixture } from '~/test/d1-batch-mock'
import { openShareable } from '~/modules/access'
import type { DB } from '~/types/db'

const searchIndexMock = vi.hoisted(() => ({
  search: vi.fn(),
  groupMembers: vi.fn(),
  details: vi.fn(),
}))

const storageMock = vi.hoisted(() => ({
  putArtifact: vi.fn(),
  getArtifact: vi.fn(),
  deleteArtifact: vi.fn(),
  deleteArtifactsByPrefix: vi.fn(),
  artifactR2Key: vi.fn(
    (args: { shareableId: string; versionId: string; renderType: string }) =>
      `artifacts/${args.shareableId}/${args.versionId}/index.${args.renderType}`,
  ),
  artifactContentType: vi.fn((rt: string) =>
    rt === 'md' ? 'text/markdown; charset=utf-8' : 'text/html; charset=utf-8',
  ),
}))

const sqliteRef = vi.hoisted(() => ({
  current: null as DatabaseSync | null,
}))

const publishBoundarySpy = vi.hoisted(() => vi.fn())

vi.mock('cloudflare:workers', () => ({
  env: {
    WORKSPACE_SEARCH_INDEX: { getByName: () => searchIndexMock },
    BUCKET: {},
    APP_ENV: 'development',
    BETTER_AUTH_SECRET: 'test-secret',
    DB: {
      prepare: (sql: string) => ({
        bind: (...params: unknown[]) => ({ sql, params }),
      }),
      batch: async (stmts: Array<{ sql: string; params: unknown[] }>) => {
        const sqlite = sqliteRef.current
        if (!sqlite) throw new Error('sqlite not bound in test')
        sqlite.exec('BEGIN')
        try {
          for (const stmt of stmts) {
            sqlite.prepare(stmt.sql).run(...(stmt.params as never[]))
          }
          sqlite.exec('COMMIT')
        } catch (err) {
          sqlite.exec('ROLLBACK')
          throw err
        }
      },
    },
  },
}))

vi.mock('~/services/storage.server', () => storageMock)

vi.mock('~/modules/publish', async (importOriginal) => {
  const actual = await importOriginal<typeof import('~/modules/publish')>()
  return {
    ...actual,
    publish: (...args: Parameters<typeof actual.publish>) => {
      publishBoundarySpy(...args)
      return actual.publish(...args)
    },
  }
})

import { defaultVisibilityFor, type ArtifactKind } from '~/lib/shareable-types'
import { sandboxVersionLabel } from '~/lib/hosts'
import { MAX_TITLE_OVERRIDE_LENGTH } from '~/lib/product-contracts'
import { isOrgWorkspace } from '~/lib/user'
import {
  getOwnedShareableSummary,
  listOwnedShareables,
} from '~/services/owned-shareables.server'
import { createVersion, uploadShareable } from '~/modules/publish'
import {
  editComment,
  loadCommentThreads,
  startCommentThread,
  loadCommentAccess,
} from '~/modules/comment'
import { createProjectContainer } from '~/modules/organize'
import type { ProjectBaseVisibility } from '~/lib/shareable-types'
import type { CommentThreadView } from '~/lib/comments'
import { loadMcpUser, mcpUserAsSessionUser } from './identity.server'
import type { RateLimiter } from '~/services/rate-limit.server'
import { serveMcpRequest } from './server.server'
import {
  buildArtifactFile,
  capSource,
  editShareError,
  inferFormat,
  publishContentHash,
  singleFileFormat,
  toMcpCommentThread,
} from './tools.server'
import { projectScopeLabel, scopeLabel } from './tool-support.server'

test('edit_artifact maps a project placement refusal', () => {
  const result = editShareError({ kind: 'invalid-visibility' })
  expect(result.isError).toBe(true)
  const content = result.content[0]
  if (content?.type !== 'text') throw new Error('expected error text')
  expect(JSON.parse(content.text).error).toMatchObject({
    code: 'invalid-visibility',
    recoverable_by: 'agent',
    message: 'Project visibility requires the artifact to be in a project.',
  })
})

test('edit_artifact preserves the link publication retry contract', () => {
  const result = editShareError({
    kind: 'link-publish-rate-limited',
    limit: 20,
    retryAfterSeconds: 7201,
  })
  expect(result.isError).toBe(true)
  expect(result.content[0]).toMatchObject({ type: 'text' })
  const payload = JSON.parse(
    result.content[0]?.type === 'text' ? result.content[0].text : '',
  )
  expect(payload.error).toMatchObject({
    code: 'link-publish-rate-limited',
    recoverable_by: 'agent',
    hint: expect.stringContaining('Do not retry now'),
  })
  expect(payload.error.message).toContain('3 hours')
})

async function createTestProject(
  db: Parameters<typeof createProjectContainer>[0],
  workspaceId: string,
  createdById: string,
  input: {
    name: string
    description: string | null
    baseVisibility: ProjectBaseVisibility
  },
): Promise<string> {
  const result = await createProjectContainer(
    db,
    workspaceId,
    createdById,
    input,
  )
  if (result.kind !== 'ok') {
    throw new Error(`expected project creation ok, got ${result.kind}`)
  }
  return result.id
}

const MODERN_META = {
  'io.modelcontextprotocol/protocolVersion': '2026-07-28',
  'io.modelcontextprotocol/clientInfo': { name: 'test', version: '0' },
  'io.modelcontextprotocol/clientCapabilities': {},
}

async function callMcp(
  db: Kysely<DB>,
  method: string,
  params: Record<string, unknown> = {},
  rateLimiters: {
    perUser: RateLimiter | null
    perWorkspace: RateLimiter | null
  } = { perUser: null, perWorkspace: null },
  era: 'legacy' | 'modern' = 'legacy',
): Promise<{ result?: Record<string, unknown>; error?: unknown }> {
  const modern = era === 'modern'
  const response = await serveMcpRequest(
    new Request('https://artifactshare.com/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
        ...(modern
          ? {
              'mcp-protocol-version': '2026-07-28',
              'mcp-method': method,
              ...(typeof params.name === 'string'
                ? { 'mcp-name': params.name }
                : {}),
            }
          : {}),
      },
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method,
        params: modern ? { ...params, _meta: MODERN_META } : params,
      }),
    }),
    {
      identity: {
        userId: 'owner-1',
        clientId: 'client-1',
        scopes: ['openid'],
        mode: 'oauth',
      },
      readOnly: false,
      skillsEnabled: false,
      db,
      executionContext: { waitUntil: vi.fn() } as unknown as ExecutionContext,
      baseUrl: 'https://artifactshare.com',
      rateLimiters,
    },
  )
  return (await response.json()) as {
    result?: Record<string, unknown>
    error?: unknown
  }
}

// Drive a single stateless JSON-RPC call through the real MCP server + transport
// so the SDK validates our structuredContent against each tool's outputSchema —
// the one check that only runs end-to-end, not in the helper unit tests.
async function callTool(
  db: Kysely<DB>,
  name: string,
  args: Record<string, unknown> = {},
  rateLimiters: {
    perUser: RateLimiter | null
    perWorkspace: RateLimiter | null
  } = { perUser: null, perWorkspace: null },
): Promise<{ result?: Record<string, unknown>; error?: unknown }> {
  return callMcp(db, 'tools/call', { name, arguments: args }, rateLimiters)
}

describe('inferFormat', () => {
  test('detects HTML from a document or executable signal', () => {
    expect(inferFormat('<!DOCTYPE html><html></html>')).toBe('html')
    expect(inferFormat('  <html><body>hi</body></html>')).toBe('html')
    expect(inferFormat('<div id="app"></div><script>run()</script>')).toBe(
      'html',
    )
  })

  test('keeps Markdown that embeds raw HTML as markdown', () => {
    expect(inferFormat('# Title\n\n<img src="chart.png">\n\n| a | b |')).toBe(
      'markdown',
    )
    expect(inferFormat('Text with a <a href="x">link</a> inline.')).toBe(
      'markdown',
    )
    expect(inferFormat('<div class="note">just a fragment</div>')).toBe(
      'markdown',
    )
  })

  test('treats prose without tags as markdown', () => {
    expect(inferFormat('# Heading\n\nSome **bold** text.')).toBe('markdown')
  })

  test('an explicit format wins over inference', () => {
    expect(inferFormat('# looks like markdown', 'html')).toBe('html')
    expect(inferFormat('<html></html>', 'markdown')).toBe('markdown')
  })
})

describe('buildArtifactFile', () => {
  test('html gets an .html name and text/html type', () => {
    const file = buildArtifactFile('<p>hi</p>', 'html')
    expect(file.name).toBe('artifact.html')
    expect(file.type).toContain('text/html')
  })

  test('markdown gets an .md name and text/markdown type', () => {
    const file = buildArtifactFile('# hi', 'markdown')
    expect(file.name).toBe('artifact.md')
    expect(file.type).toContain('text/markdown')
  })
})

describe('scopeLabel', () => {
  test('uses the i18n catalog for the given locale', () => {
    expect(scopeLabel('workspace', 'ja')).toBe('社内全員')
    expect(scopeLabel('private', 'ja')).toBe('個別共有')
    expect(scopeLabel('project', 'ja')).toBe('プロジェクト')
    expect(scopeLabel('workspace', 'en')).toBe('Company')
    expect(scopeLabel('private', 'en')).toBe('Specific')
  })

  test('falls back to the default locale for null / unsupported locales', () => {
    expect(scopeLabel('workspace', null)).toBe('Company')
    expect(scopeLabel('workspace', 'en-US')).toBe('Company')
  })

  test('returns the raw value for an unknown visibility instead of throwing', () => {
    // The column has no CHECK constraint; a legacy value like 'public' must not
    // crash the caller (this was the real list_artifacts failure).
    expect(scopeLabel('public', 'ja')).toBe('public')
  })
})

describe('projectScopeLabel', () => {
  test('labels each base visibility from the i18n catalog', () => {
    expect(projectScopeLabel('workspace', 'ja')).toBe('社内全員')
    expect(projectScopeLabel('private', 'ja')).toBe('メンバーのみ')
    expect(projectScopeLabel('workspace', 'en')).toBe(
      'Everyone in this workspace',
    )
    expect(projectScopeLabel('private', 'en')).toBe('Project members only')
  })

  test('falls back to the default locale for null / unsupported locales', () => {
    expect(projectScopeLabel('workspace', null)).toBe(
      'Everyone in this workspace',
    )
    expect(projectScopeLabel('private', 'en-US')).toBe('Project members only')
  })
})

describe('publishContentHash', () => {
  test('is stable regardless of grant-email order', async () => {
    const base = {
      format: 'html' as const,
      visibility: 'private' as const,
      title: 'T' as string | undefined,
      content: '<p>x</p>',
      containerId: null as string | null,
    }
    const h1 = await publishContentHash({
      ...base,
      grantEmails: ['a@x.com', 'b@x.com'],
    })
    const h2 = await publishContentHash({
      ...base,
      grantEmails: ['b@x.com', 'a@x.com'],
    })
    expect(h1).toBe(h2)
  })

  test('changes when the content changes', async () => {
    const base = {
      format: 'markdown' as const,
      visibility: 'workspace' as const,
      grantEmails: [] as string[],
      title: undefined as string | undefined,
      containerId: null as string | null,
    }
    const h1 = await publishContentHash({ ...base, content: 'one' })
    const h2 = await publishContentHash({ ...base, content: 'two' })
    expect(h1).not.toBe(h2)
  })

  test('changes when the destination project changes', async () => {
    // The same content posted to two different projects must be two artifacts,
    // not an idempotent resend — so the destination is part of the key.
    const base = {
      format: 'markdown' as const,
      visibility: 'project' as const,
      grantEmails: [] as string[],
      title: undefined as string | undefined,
      content: '# same body',
    }
    const inbox = await publishContentHash({ ...base, containerId: null })
    const projA = await publishContentHash({ ...base, containerId: 'proj-a' })
    const projB = await publishContentHash({ ...base, containerId: 'proj-b' })
    expect(new Set([inbox, projA, projB]).size).toBe(3)
  })

  test('does not change when Slack notification preference changes', async () => {
    const base = {
      format: 'html' as const,
      visibility: 'workspace' as const,
      grantEmails: [] as string[],
      title: undefined as string | undefined,
      content: '<p>same</p>',
      containerId: 'proj-a',
    }
    const withPreference = (slackNotify: boolean) =>
      publishContentHash({
        ...base,
        slackNotify,
      } as Parameters<typeof publishContentHash>[0])
    const enabled = await withPreference(true)
    const disabled = await withPreference(false)
    expect(disabled).toBe(enabled)
  })
})

describe('singleFileFormat', () => {
  test('maps single-file kinds to the publish/update format vocabulary', () => {
    expect(singleFileFormat('markdown_page')).toBe('markdown')
    expect(singleFileFormat('html_page')).toBe('html')
  })

  test('returns null for multi-file bundle kinds', () => {
    expect(singleFileFormat('static_site')).toBeNull()
    expect(singleFileFormat('spa')).toBeNull()
    expect(singleFileFormat('workspace_app')).toBeNull()
  })

  test('returns null for a binary PDF so it is never read as text', () => {
    expect(singleFileFormat('pdf')).toBeNull()
  })

  test('returns null for a binary video so it is never read as text', () => {
    expect(singleFileFormat('video')).toBeNull()
  })
})

describe('capSource', () => {
  test('passes a body within the cap through untruncated', () => {
    expect(capSource('# short doc')).toEqual({
      content: '# short doc',
      truncated: false,
      nextOffset: null,
    })
  })

  test('truncates and flags a body over the cap', () => {
    const result = capSource('a'.repeat(200_001))
    expect(result.truncated).toBe(true)
    expect(result.content).toHaveLength(200_000)
    expect(result.nextOffset).toBe(200_000)
  })

  test('reads the remainder from next_offset and finishes untruncated', () => {
    const body = 'a'.repeat(200_001)
    const first = capSource(body)
    expect(first.nextOffset).toBe(200_000)
    const rest = capSource(body, first.nextOffset ?? 0)
    expect(rest.content).toBe('a')
    expect(rest.truncated).toBe(false)
    expect(rest.nextOffset).toBeNull()
  })

  test('an offset past the end returns empty and untruncated', () => {
    expect(capSource('abc', 99)).toEqual({
      content: '',
      truncated: false,
      nextOffset: null,
    })
  })

  test('does not leave a split surrogate pair at the cut boundary', () => {
    // '😀' is a surrogate pair; with 199_999 leading chars its high surrogate
    // lands at index 199_999, exactly the cut. It must be dropped, not kept lone.
    const { content, truncated, nextOffset } = capSource(
      `${'a'.repeat(199_999)}😀b`,
    )
    expect(truncated).toBe(true)
    expect(content).toHaveLength(199_999)
    const lastUnit = content.charCodeAt(content.length - 1)
    expect(lastUnit < 0xd800 || lastUnit > 0xdfff).toBe(true)
    // next_offset points at the dropped high surrogate, so continuing from it
    // re-reads the whole pair rather than skipping it.
    expect(nextOffset).toBe(199_999)
    const rest = capSource(`${'a'.repeat(199_999)}😀b`, nextOffset ?? 0)
    expect(rest.content).toBe('😀b')
  })
})

describe('toMcpCommentThread', () => {
  const baseThread: CommentThreadView = {
    messageCount: 1,
    replyCount: 0,
    olderCursor: null,
    id: 't1',
    status: 'open',
    subject: { kind: 'artifact' },
    createdAt: '2026-05-01T00:00:00.000Z',
    updatedAt: '2026-05-02T00:00:00.000Z',
    resolvedAt: null,
    canResolve: true,
    messages: [
      {
        id: 'm1',
        body: 'Looks good',
        agent: null,
        createdAt: '2026-05-01T00:00:00.000Z',
        updatedAt: '2026-05-01T00:00:00.000Z',
        author: {
          id: 'u1',
          name: 'Alice',
          email: 'alice@example.com',
          image: 'https://img.example/a.png',
        },
        canEdit: true,
        canDelete: true,
      },
    ],
  }

  test('maps an artifact-level thread and keeps only agent-relevant fields', () => {
    const mapped = toMcpCommentThread(baseThread)
    expect(mapped.anchor).toEqual({
      kind: 'artifact',
      quoted_text: null,
      state: null,
    })
    expect(mapped.messages[0]).toEqual({
      message_id: 'm1',
      author_name: 'Alice',
      author_email: 'alice@example.com',
      agent: null,
      body: 'Looks good',
      created_at: '2026-05-01T00:00:00.000Z',
      updated_at: '2026-05-01T00:00:00.000Z',
    })
    // The viewer's UI-only permission flags and avatar image stay out of the payload.
    expect(mapped).not.toHaveProperty('canResolve')
    expect(mapped.messages[0]).not.toHaveProperty('canEdit')
    expect(mapped.messages[0]).not.toHaveProperty('canDelete')
    expect(mapped.messages[0]).not.toHaveProperty('author_image')
  })

  // Stored context reaches agents; viewer offsets and CSS selectors stay internal.
  function textSubject(
    override: Partial<Extract<CommentThreadView['subject'], { kind: 'text' }>>,
  ): CommentThreadView['subject'] {
    return {
      kind: 'text',
      state: 'attached',
      quotedText: 'the second paragraph',
      prefixText: '',
      suffixText: '',
      targetPath: '/index.html',
      versionId: 'v1',
      textStart: 10,
      textEnd: 30,
      cssPath: null,
      ...override,
    }
  }

  test('maps a text anchor with its quote and attachment state', () => {
    const mapped = toMcpCommentThread({
      ...baseThread,
      id: 't2',
      status: 'resolved',
      resolvedAt: '2026-05-03T00:00:00.000Z',
      subject: textSubject({}),
    })
    expect(mapped.status).toBe('resolved')
    expect(mapped.resolved_at).toBe('2026-05-03T00:00:00.000Z')
    expect(mapped.anchor).toEqual({
      kind: 'text',
      quoted_text: 'the second paragraph',
      state: 'attached',
      quote_before: '',
      quote_after: '',
      version_id: 'v1',
      target_path: '/index.html',
    })
  })

  test('returns the page location of a static-site route anchor', () => {
    const mapped = toMcpCommentThread({
      ...baseThread,
      subject: textSubject({ targetPath: '/index.html#/billing' }),
    })
    expect(mapped.anchor).toMatchObject({
      target_path: '/index.html#/billing',
    })
  })

  test('marks an orphaned anchor so the agent knows the quote no longer matches', () => {
    const mapped = toMcpCommentThread({
      ...baseThread,
      subject: textSubject({
        state: 'orphaned',
        quotedText: 'a span a later edit removed',
      }),
    })
    expect(mapped.anchor.state).toBe('orphaned')
  })
})

// ── headless wiring against the real schema ──────────────────────

const NOW = '2026-05-22T00:00:00.000Z'

async function seedWorkspace(
  db: Kysely<DB>,
  args: { id: string; hd: string | null; plan?: BillingPlan },
) {
  await db
    .insertInto('workspaces')
    .values({
      id: args.id,
      hd: args.hd,
      name: args.hd ?? 'Personal',
      created_at: NOW,
      plan: args.plan ?? 'free',
      storage_used_bytes: 0,
      storage_updated_at: NOW,
    })
    .execute()
}

async function seedUser(
  db: Kysely<DB>,
  args: {
    id: string
    workspaceId: string
    email?: string
    name?: string
    locale?: string | null
  },
) {
  await db
    .insertInto('users')
    .values({
      id: args.id,
      email: args.email ?? `${args.id}@example.com`,
      email_verified: 1,
      name: args.name ?? args.id,
      image: null,
      created_at: NOW,
      updated_at: NOW,
      workspace_id: args.workspaceId,
      locale: args.locale ?? null,
    })
    .execute()
}

describe('headless publish wiring', () => {
  let db: Kysely<DB>

  beforeEach(async () => {
    const fixture = createD1BatchFixture({ sqlite: sqliteRef })
    db = fixture.db
    sqliteRef.current = fixture.sqlite
    storageMock.putArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.deleteArtifact.mockReset().mockResolvedValue(undefined)
    storageMock.getArtifact.mockReset()
    publishBoundarySpy.mockClear()
    await seedWorkspace(db, { id: 'ws-a', hd: 'example.com' })
    await seedUser(db, { id: 'owner-1', workspaceId: 'ws-a', name: 'Owner' })
  })

  afterEach(async () => {
    await db.destroy()
    sqliteRef.current = null
  })

  test('loadMcpUser joins the workspace identity the tools need', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    expect(user).toEqual({
      id: 'owner-1',
      email: 'owner-1@example.com',
      emailVerified: true,
      name: 'Owner',
      workspaceId: 'ws-a',
      hd: 'example.com',
      msTenantId: null,
      kind: 'human',
      locale: null,
      plan: 'free',
      workspaceName: 'example.com',
      storageUsedBytes: 0,
      storageQuotaBytes: 104857600,
      selfUploadEnabled: true,
    })
  })

  test('loadMcpUser exposes claimed domains for domain-claim workspaces', async () => {
    await seedWorkspace(db, { id: 'ws-claim', hd: null })
    await seedUser(db, {
      id: 'claim-user',
      workspaceId: 'ws-claim',
      email: 'claim-user@corp.com',
    })
    await db
      .insertInto('workspace_domain_claims')
      .values([
        {
          domain: 'another.example',
          workspace_id: 'ws-claim',
          source: 'microsoft_verified_domain',
          provider_tenant_id: 'tenant-1',
          created_at: NOW,
          updated_at: NOW,
        },
        {
          domain: 'corp.com',
          workspace_id: 'ws-claim',
          source: 'microsoft_verified_domain',
          provider_tenant_id: 'tenant-1',
          created_at: NOW,
          updated_at: NOW,
        },
      ])
      .execute()

    const user = await loadMcpUser(db, 'claim-user')

    expect(user).toMatchObject({
      id: 'claim-user',
      workspaceId: 'ws-claim',
      hd: 'corp.com',
      msTenantId: null,
      kind: 'human',
    })
  })

  test('loadMcpUser preserves a Google hosted-domain alias', async () => {
    await seedWorkspace(db, { id: 'ws-google-alias', hd: null })
    await seedUser(db, {
      id: 'google-alias-user',
      workspaceId: 'ws-google-alias',
      email: 'user@alias.example',
    })
    await db
      .insertInto('workspace_domain_claims')
      .values([
        {
          domain: 'corp.com',
          workspace_id: 'ws-google-alias',
          source: 'google_hd',
          provider_tenant_id: null,
          created_at: NOW,
          updated_at: NOW,
        },
        {
          domain: 'alias.example',
          workspace_id: 'ws-google-alias',
          source: 'microsoft_verified_domain',
          provider_tenant_id: 'tenant-other',
          created_at: NOW,
          updated_at: NOW,
        },
      ])
      .execute()

    await expect(loadMcpUser(db, 'google-alias-user')).resolves.toMatchObject({
      workspaceId: 'ws-google-alias',
      hd: 'corp.com',
    })
  })

  test('loadMcpUser resolves a duplicate claim through the canonical tenant', async () => {
    await seedWorkspace(db, { id: 'ws-tenant', hd: null })
    await db
      .updateTable('workspaces')
      .set({ ms_tenant_id: 'tenant-1' })
      .where('id', '=', 'ws-tenant')
      .execute()
    await seedWorkspace(db, { id: 'ws-duplicate', hd: null })
    await seedUser(db, {
      id: 'tenant-user',
      workspaceId: 'ws-tenant',
      email: 'tenant-user@example.com',
    })
    await db
      .insertInto('workspace_domain_claims')
      .values({
        domain: 'example.com',
        workspace_id: 'ws-duplicate',
        source: 'microsoft_verified_domain',
        provider_tenant_id: 'tenant-1',
        created_at: NOW,
        updated_at: NOW,
      })
      .execute()

    await expect(loadMcpUser(db, 'tenant-user')).resolves.toMatchObject({
      workspaceId: 'ws-tenant',
      hd: 'example.com',
      msTenantId: 'tenant-1',
    })
  })

  test('loadMcpUser returns null for an unknown user', async () => {
    expect(await loadMcpUser(db, 'nobody')).toBeNull()
  })

  test('tools list preserves MCP input limits and broad output advertisements', async () => {
    const body = await callMcp(db, 'tools/list')
    const tools = body.result?.tools as Array<{
      name: string
      inputSchema: { properties: Record<string, Record<string, unknown>> }
      outputSchema: { properties: Record<string, Record<string, unknown>> }
    }>
    const byName = new Map(tools.map((tool) => [tool.name, tool]))
    const post = byName.get('post_comment')!.inputSchema.properties
    const withoutDescription = ({
      description: _description,
      ...schema
    }: Record<string, unknown>) => schema
    expect(withoutDescription(post.quote!)).toEqual({
      type: 'string',
      minLength: 1,
    })
    expect(withoutDescription(post.quote_before!)).toEqual({ type: 'string' })
    expect(withoutDescription(post.quote_after!)).toEqual({ type: 'string' })
    expect(withoutDescription(post.agent!)).toEqual({
      type: 'string',
      maxLength: 30,
    })
    expect(withoutDescription(post.client_mutation_id!)).toEqual({
      type: 'string',
      minLength: 1,
      maxLength: 128,
    })
    for (const name of [
      'update_comment',
      'resolve_comment',
      'reopen_comment',
      'delete_comment',
    ]) {
      const input = byName.get(name)!.inputSchema.properties
      expect(withoutDescription(input.thread_id!)).toEqual({
        type: 'string',
        minLength: 1,
      })
      if (input.message_id)
        expect(withoutDescription(input.message_id)).toEqual({
          type: 'string',
          minLength: 1,
        })
    }
    for (const name of ['share_artifact', 'edit_artifact']) {
      expect(byName.get(name)!.inputSchema.properties.visibility!.enum).toEqual(
        ['workspace', 'project', 'private', 'link'],
      )
    }

    // These constraints belong to output validation, not the MCP advertisement.
    // Check nested fields too (version metadata, project counts and comments).
    // The PDF page number alone advertises its integer bounds.
    const pageNumber = { type: 'integer', minimum: 1, maximum: 100_000 }
    for (const tool of tools) {
      const json = JSON.stringify(tool.outputSchema).replaceAll(
        `"page_number":${JSON.stringify(pageNumber)}`,
        '',
      )
      expect(json).not.toContain('"format":"uri"')
      for (const keyword of ['minLength', 'minimum', 'maximum']) {
        expect(json, `${tool.name}: ${keyword}`).not.toContain(`"${keyword}":`)
      }
    }
    const deletion = byName.get('delete_comment')!.outputSchema
    expect(deletion.properties.deleted_message_id).toEqual({ type: 'string' })
    expect(deletion).not.toHaveProperty(
      'required',
      expect.arrayContaining(['deleted_message_id']),
    )
    const read = byName.get('get_artifact')!.outputSchema.properties
    expect(read.next_offset).toEqual({ type: ['number', 'null'] })
    expect(read.size_bytes).toEqual({ type: 'number' })
    for (const name of ['create_project', 'edit_project']) {
      expect(byName.get(name)!.outputSchema.properties.file_count).toEqual({
        type: 'number',
      })
    }
    for (const name of ['delete_artifact', 'delete_comment']) {
      expect(byName.get(name)!.outputSchema.properties.deleted).toEqual({
        type: 'boolean',
      })
    }
    expect(
      byName.get('post_comment')!.outputSchema.properties.thread,
    ).toMatchObject({
      properties: {
        anchor: {
          type: 'object',
          properties: {
            kind: { type: 'string', enum: ['artifact', 'text'] },
            quoted_text: { type: ['string', 'null'] },
            page_number: pageNumber,
          },
        },
      },
    })
    expect(byName.get('edit_project')!.outputSchema.properties).toMatchObject({
      archived: { type: 'boolean' },
      audience: { type: 'array', items: { type: 'string' } },
    })
  })

  test('broad MCP output advertisements still validate against the shared contract', async () => {
    const register = vi.spyOn(McpServer.prototype, 'registerTool')
    try {
      await callMcp(db, 'tools/list')
      const calls = register.mock.calls as unknown as Array<
        [string, { outputSchema: z.ZodObject<Record<string, z.ZodType>> }]
      >
      const fields = (name: string) =>
        calls.find(([tool]) => tool === name)![1].outputSchema.shape
      const offset = fields('get_artifact').next_offset!
      for (const value of [null, 0, 12])
        expect(offset.safeParse(value).success).toBe(true)
      for (const value of [-1, 0.5])
        expect(offset.safeParse(value).success).toBe(false)
      const deletedMessage = fields('delete_comment').deleted_message_id!
      expect(deletedMessage.safeParse(undefined).success).toBe(true)
      expect(deletedMessage.safeParse('message-a').success).toBe(true)
      expect(deletedMessage.safeParse('').success).toBe(false)
      expect(deletedMessage.safeParse(1).success).toBe(false)
      const deleted = fields('delete_artifact').deleted!
      expect(deleted.safeParse(true).success).toBe(true)
      expect(deleted.safeParse(false).success).toBe(false)
      const project = fields('edit_project')
      expect(project.file_count!.safeParse(0.5).success).toBe(false)
      expect(project.archived!.safeParse(false).success).toBe(true)
      expect(project.audience!.safeParse(['reader@example.com']).success).toBe(
        true,
      )
    } finally {
      register.mockRestore()
    }
  })

  test('tools list advertises accurate tool annotations', async () => {
    const body = await callMcp(db, 'tools/list')
    const tools = body.result?.tools as Array<{
      name: string
      annotations: Record<string, boolean>
    }>
    // Values are read-only, destructive, idempotent, and open-world, in order.
    const expected: Record<string, boolean[]> = {
      whoami: [true, false, true, false],
      list_artifacts: [true, false, true, false],
      get_artifact: [true, false, true, false],
      preview_artifact: [true, false, true, false],
      list_comments: [true, false, true, false],
      list_projects: [true, false, true, false],
      share_artifact: [false, true, false, true],
      update_artifact: [false, true, false, true],
      append_artifact: [false, true, false, true],
      edit_artifact: [false, true, true, true],
      delete_artifact: [false, true, false, true],
      post_comment: [false, false, false, true],
      update_comment: [false, true, true, true],
      resolve_comment: [false, false, true, false],
      reopen_comment: [false, false, true, false],
      delete_comment: [false, true, false, false],
      create_project: [false, false, false, false],
      edit_project: [false, true, true, true],
    }
    expect(tools.map(({ name }) => name).sort()).toEqual(
      Object.keys(expected).sort(),
    )
    for (const { name, annotations } of tools) {
      const [readOnlyHint, destructiveHint, idempotentHint, openWorldHint] =
        expected[name]!
      expect(annotations).toEqual({
        readOnlyHint,
        destructiveHint,
        idempotentHint,
        openWorldHint,
      })
    }
  })

  test('write tool descriptions stay scoped to MCP behavior', async () => {
    const body = await callMcp(db, 'tools/list')
    const tools = body.result?.tools as Array<{
      name?: string
      description?: string
      inputSchema?: {
        properties?: Record<string, { description?: string }>
      }
    }>
    const byName = new Map(tools.map((tool) => [tool.name, tool.description]))
    const names = tools.map((tool) => tool.name)

    expect(names).not.toContain('publish_artifact')
    expect(names).toContain('share_artifact')
    expect(names).toContain('append_artifact')
    expect(names).toContain('list_comments')
    expect(names).toContain('resolve_comment')
    expect(names).toContain('reopen_comment')

    expect(byName.get('share_artifact')).toContain(
      'Share one HTML or Markdown document from the content input',
    )
    expect(byName.get('update_artifact')).toContain(
      'The content input must contain the complete new source',
    )
    expect(byName.get('append_artifact')).toContain(
      'No newline or separator is inserted',
    )
    expect(byName.get('append_artifact')).toContain(
      'read the artifact with get_artifact before retrying',
    )
    const share = tools.find((tool) => tool.name === 'share_artifact')
    expect(share?.inputSchema?.properties?.visibility?.description).toContain(
      'private for a personal account',
    )
  })

  test('tool descriptions do not contain client routing or authentication instructions', async () => {
    const body = await callMcp(db, 'tools/list')
    const tools = body.result?.tools as Array<{
      name?: string
      description?: string
    }>
    const descriptions = tools.map((tool) => tool.description ?? '')
    for (const description of descriptions) {
      expect(description).not.toContain('Honor an explicit route choice')
      expect(description).not.toContain('otherwise route by capabilities')
      expect(description).not.toContain('MCP OAuth is separate')
      expect(description).not.toContain('auth_required')
      expect(description).not.toContain('npm exec')
      expect(description).not.toContain('briefly mention')
    }
  })

  test('get_artifact description names readback fields and continuation', async () => {
    const body = await callMcp(db, 'tools/list')
    const tools = body.result?.tools as Array<{
      name?: string
      description?: string
    }>
    const description = tools.find(
      (tool) => tool.name === 'get_artifact',
    )?.description
    expect(description).toContain('content')
    expect(description).toContain('version_id')
    expect(description).toContain('truncated:true')
    expect(description).toContain('next_offset')
    expect(description).toContain('concatenate the content parts')
  })

  test('resource discovery retains human activity order after a publisher version', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const first = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# First', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    const second = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Second', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (first.kind !== 'ok' || second.kind !== 'ok')
      throw new Error('publish failed')
    await db
      .updateTable('shareables')
      .set({ updated_at: '2026-06-01T00:00:00.000Z' })
      .where('id', '=', first.id)
      .execute()
    await db
      .updateTable('shareables')
      .set({ updated_at: '2026-06-02T00:00:00.000Z' })
      .where('id', '=', second.id)
      .execute()
    await db
      .insertInto('publisher_clients')
      .values({
        id: 'client1',
        user_id: user.id,
        workspace_id: user.workspaceId,
        name: 'Reports',
        created_at: NOW,
      })
      .execute()
    const version = await db
      .selectFrom('versions')
      .selectAll()
      .where('shareable_id', '=', first.id)
      .executeTakeFirstOrThrow()
    await db
      .insertInto('versions')
      .values({
        ...version,
        id: 'scheduled-version',
        created_by_publisher_client_id: 'client1',
        created_at: NOW,
        published_at: NOW,
      })
      .execute()
    await db
      .updateTable('shareables')
      .set({ current_version_id: 'scheduled-version', updated_at: NOW })
      .where('id', '=', first.id)
      .execute()
    const result = await callMcp(db, 'resources/list')
    expect(result.error).toBeUndefined()
    const resources = result.result?.resources as Array<{ uri: string }>
    expect(resources.map((row) => row.uri)).toEqual([
      `https://artifactshare.com/a/${second.id}`,
      `https://artifactshare.com/a/${first.id}`,
    ])
  })

  test.each(['production', 'development'])(
    'advertises only usercontent templates accepted in %s',
    async (environment) => {
      const original = env.APP_ENV
      Object.assign(env, { APP_ENV: environment })
      try {
        const response = await callMcp(db, 'resources/templates/list')
        expect(response.error).toBeUndefined()
        const templates = response.result?.resourceTemplates as Array<{
          name: string
          uriTemplate: string
        }>
        const content = templates.filter((template) =>
          template.name.startsWith('artifact-usercontent'),
        )
        expect(content).toHaveLength(2)
        for (const template of content) {
          const uri = template.uriTemplate
            .replace('{identity}', sandboxVersionLabel('abc123def4', 'v1'))
            .replace('{+path}', 'index.html')
          expect(artifactIdFromResourceUri(new URL(uri))).toBe('abc123def4')
          expect(uri).toContain(
            environment === 'production'
              ? '.artifactshareusercontent.com/'
              : '.usercontent.localhost:5174/',
          )
        }
      } finally {
        Object.assign(env, { APP_ENV: original })
      }
    },
  )

  test('advertises artifact URLs as a template and lists readable artifacts by title', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const markdown = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Derived title\n\nbody', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    const html = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile(
        '<html><head><title>HTML title</title></head><body></body></html>',
        'html',
      ),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (markdown.kind !== 'ok' || html.kind !== 'ok') {
      throw new Error('publish failed')
    }
    await db
      .updateTable('shareables')
      .set({ title_override: 'Custom title' })
      .where('id', '=', markdown.id)
      .execute()

    const templates = await callMcp(db, 'resources/templates/list')
    expect(templates.error).toBeUndefined()
    expect(templates.result?.resourceTemplates).toEqual([
      {
        name: 'artifact',
        uriTemplate: 'https://artifactshare.com/a/{id}',
        title: 'Artifact Share artifact',
        description:
          'Reads the current Markdown or HTML source of an Artifact Share artifact.',
      },
      {
        name: 'artifact-link-root',
        uriTemplate: 'https://{identity}.artifactshare.link/',
        title: 'Artifact Share artifact',
        description:
          'Reads the current Markdown or HTML source of an Artifact Share artifact.',
      },
      {
        name: 'artifact-link-content',
        uriTemplate: 'https://{identity}.artifactshare.link/{+path}',
        title: 'Artifact Share artifact',
        description:
          'Reads the current Markdown or HTML source of an Artifact Share artifact.',
      },
      ...[
        [
          'artifact-usercontent-development-root',
          'https://{identity}.usercontent.localhost:5174/',
        ],
        [
          'artifact-usercontent-development-content',
          'https://{identity}.usercontent.localhost:5174/{+path}',
        ],
      ].map(([name, uriTemplate]) => ({
        name,
        uriTemplate,
        title: 'Artifact Share artifact',
        description:
          'Reads the current Markdown or HTML source of an Artifact Share artifact.',
      })),
      {
        name: 'artifact-link-development-root',
        uriTemplate: 'https://{identity}.localhost:5173/',
        title: 'Artifact Share artifact',
        description:
          'Reads the current Markdown or HTML source of an Artifact Share artifact.',
      },
      {
        name: 'artifact-link-development-content',
        uriTemplate: 'https://{identity}.localhost:5173/{+path}',
        title: 'Artifact Share artifact',
        description:
          'Reads the current Markdown or HTML source of an Artifact Share artifact.',
      },
    ])

    const listed = await callMcp(db, 'resources/list')
    expect(listed.error).toBeUndefined()
    expect(listed.result?.resources).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          uri: `https://artifactshare.com/a/${markdown.id}`,
          name: `Custom title — https://artifactshare.com/a/${markdown.id}`,
          title: 'Custom title',
          description: 'Current Markdown source from Artifact Share.',
          mimeType: 'text/markdown',
        }),
        expect.objectContaining({
          uri: `https://artifactshare.com/a/${html.id}`,
          name: `HTML title — https://artifactshare.com/a/${html.id}`,
          title: 'HTML title',
          description: 'Current HTML source from Artifact Share.',
          mimeType: 'text/html',
        }),
      ]),
    )
    expect(listed.result?.resources).not.toEqual(
      expect.arrayContaining([
        expect.objectContaining({ uri: 'ui://artifact-preview.html' }),
      ]),
    )

    const preview = await callMcp(db, 'resources/read', {
      uri: 'ui://artifact-preview.html',
    })
    expect(preview.error).toBeUndefined()
    expect(preview.result?.contents).toEqual([
      expect.objectContaining({
        uri: 'ui://artifact-preview.html',
        mimeType: 'text/html;profile=mcp-app',
      }),
    ])
  })

  test('does not reveal link-only artifacts in the resource list without identity-bound access', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', link_sharing_enabled: 1 })
      .where('id', '=', 'ws-a')
      .execute()
    await seedUser(db, { id: 'mate-link-resource', workspaceId: 'ws-a' })
    const mate = await loadMcpUser(db, 'mate-link-resource')
    if (!mate) throw new Error('seed failed')
    const source = '# Unlisted link resource'
    const published = await uploadShareable(db, mate, {
      createdVia: 'web',
      file: buildArtifactFile(source, 'markdown'),
      visibility: 'link',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    const uri = `https://artifactshare.com/a/${published.id}`
    const ungranted = await callMcp(db, 'resources/list')
    const ungrantedResources = ungranted.result?.resources as Array<{
      uri?: string
    }>
    expect(ungrantedResources.map((resource) => resource.uri)).not.toContain(
      uri,
    )

    storageMock.getArtifact.mockResolvedValue({
      text: async () => source,
      size: source.length,
    })
    const directRead = await callMcp(db, 'resources/read', { uri })
    expect(directRead.error).toBeUndefined()

    await db
      .insertInto('shareable_grants')
      .values({
        shareable_id: published.id,
        granted_email: 'OWNER-1@EXAMPLE.COM',
        granted_at: NOW,
        granted_by: mate.id,
      })
      .execute()
    const granted = await callMcp(db, 'resources/list')
    const grantedResources = granted.result?.resources as Array<{
      uri?: string
    }>
    const linkUri = `https://${published.id}.localhost:5173/`
    expect(grantedResources.map((resource) => resource.uri)).toContain(linkUri)

    const viewerRead = await callMcp(db, 'resources/read', { uri: linkUri })
    expect(viewerRead.error).toBeUndefined()
    expect(viewerRead.result?.contents).toEqual([
      { uri: linkUri, mimeType: 'text/markdown', text: source },
    ])

    const contentUri = `https://${sandboxVersionLabel(
      published.id,
      published.versionId,
      'link',
    )}.usercontent.localhost:5174/index.md?t=ignored`
    const contentRead = await callMcp(db, 'resources/read', {
      uri: contentUri,
    })
    expect(contentRead.error).toBeUndefined()
    expect(contentRead.result?.contents).toEqual([
      { uri: contentUri, mimeType: 'text/markdown', text: source },
    ])
  })

  test('omits unsupported artifacts and lists readable multibyte artifacts', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const unsupported = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Unsupported', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    const multibyteSource = `# 日本語\n\n${'界'.repeat(70_000)}`
    const multibyte = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile(multibyteSource, 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (unsupported.kind !== 'ok' || multibyte.kind !== 'ok') {
      throw new Error('publish failed')
    }
    await db
      .updateTable('versions')
      .set({ artifact_kind: 'static_site' })
      .where('shareable_id', '=', unsupported.id)
      .execute()
    storageMock.getArtifact.mockResolvedValue({
      text: async () => multibyteSource,
      size: new TextEncoder().encode(multibyteSource).byteLength,
    })
    const listed = await callMcp(db, 'resources/list')
    const resources = listed.result?.resources as Array<{ uri?: string }>
    expect(resources.map((resource) => resource.uri)).not.toContain(
      `https://artifactshare.com/a/${unsupported.id}`,
    )
    const multibyteUri = `https://artifactshare.com/a/${multibyte.id}`
    expect(resources.map((resource) => resource.uri)).toContain(multibyteUri)

    const read = await callMcp(db, 'resources/read', { uri: multibyteUri })
    expect(read.error).toBeUndefined()
    expect(read.result?.contents).toEqual([
      {
        uri: multibyteUri,
        mimeType: 'text/markdown',
        text: multibyteSource,
      },
    ])
  })

  test('stops listing a shared-project resource after its audience grant is removed', async () => {
    await seedWorkspace(db, { id: 'ws-b', hd: 'other.example' })
    await seedUser(db, {
      id: 'external-project-owner',
      workspaceId: 'ws-b',
      email: 'owner@other.example',
    })
    const externalOwner = await loadMcpUser(db, 'external-project-owner')
    if (!externalOwner) throw new Error('seed failed')
    const projectId = await createTestProject(db, 'ws-b', externalOwner.id, {
      name: 'Shared project',
      description: null,
      baseVisibility: 'private',
    })
    await db
      .insertInto('project_share_defaults')
      .values({
        id: 'audience-resource-list',
        project_container_id: projectId,
        email: 'OWNER-1@EXAMPLE.COM',
        role: 'viewer',
        display_name: null,
        created_by_id: externalOwner.id,
        created_at: NOW,
        updated_at: NOW,
      })
      .execute()
    await db
      .insertInto('project_members')
      .values({
        container_id: projectId,
        user_id: 'owner-1',
        joined_at: NOW,
        last_seen_at: NOW,
      })
      .execute()
    const published = await uploadShareable(db, externalOwner, {
      createdVia: 'web',
      file: buildArtifactFile('# Shared project resource', 'markdown'),
      visibility: 'project',
      grantEmails: [],
      containerId: projectId,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')
    const uri = `https://artifactshare.com/a/${published.id}`

    const before = await callMcp(db, 'resources/list')
    const beforeResources = before.result?.resources as Array<{ uri?: string }>
    expect(beforeResources.map((resource) => resource.uri)).toContain(uri)

    await db
      .deleteFrom('project_share_defaults')
      .where('project_container_id', '=', projectId)
      .where('email', '=', 'OWNER-1@EXAMPLE.COM')
      .execute()

    const after = await callMcp(db, 'resources/list')
    const afterResources = after.result?.resources as Array<{ uri?: string }>
    expect(afterResources.map((resource) => resource.uri)).not.toContain(uri)
  })

  test('lists a BOM-prefixed resource at the character limit', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const decodedSource = '界'.repeat(200_000)
    const storedSource = `\uFEFF${decodedSource}`
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile(storedSource, 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')
    storageMock.getArtifact.mockResolvedValue({
      text: async () => decodedSource,
      size: new TextEncoder().encode(storedSource).byteLength,
    })

    const listed = await callMcp(db, 'resources/list')
    const resources = listed.result?.resources as Array<{ uri?: string }>
    expect(resources.map((resource) => resource.uri)).toContain(
      `https://artifactshare.com/a/${published.id}`,
    )
  })

  test('bounds exact-length validation while continuing to list small resources', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const small = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Small', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (small.kind !== 'ok') throw new Error('publish failed')
    const oversizedSource = 'x'.repeat(200_001)
    for (let index = 0; index < 11; index += 1) {
      const oversized = await uploadShareable(db, user, {
        createdVia: 'web',
        file: buildArtifactFile(oversizedSource, 'markdown'),
        visibility: 'private',
        grantEmails: [],
        containerId: null,
      })
      if (oversized.kind !== 'ok') throw new Error('publish failed')
      await db
        .updateTable('shareables')
        .set({
          updated_at: `9999-12-31T23:59:${String(index).padStart(2, '0')}.999Z`,
        })
        .where('id', '=', oversized.id)
        .execute()
    }
    storageMock.getArtifact.mockResolvedValue({
      text: async () => oversizedSource,
      size: oversizedSource.length,
    })

    const listed = await callMcp(db, 'resources/list')
    const resources = listed.result?.resources as Array<{ uri?: string }>
    expect(storageMock.getArtifact).toHaveBeenCalledTimes(10)
    expect(resources.map((resource) => resource.uri)).toContain(
      `https://artifactshare.com/a/${small.id}`,
    )
  })

  test('returns 50 readable resources without letting a newer oversized artifact displace one', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    for (let index = 0; index < 50; index += 1) {
      const published = await uploadShareable(db, user, {
        createdVia: 'web',
        file: buildArtifactFile(`# Resource ${index}`, 'markdown'),
        visibility: 'private',
        grantEmails: [],
        containerId: null,
      })
      if (published.kind !== 'ok') throw new Error('publish failed')
    }
    const oversizedSource = 'x'.repeat(200_001)
    const oversized = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile(oversizedSource, 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (oversized.kind !== 'ok') throw new Error('publish failed')
    await db
      .updateTable('shareables')
      .set({ updated_at: '9999-12-31T23:59:59.999Z' })
      .where('id', '=', oversized.id)
      .execute()
    storageMock.getArtifact.mockResolvedValue({
      text: async () => oversizedSource,
      size: oversizedSource.length,
    })

    const listed = await callMcp(db, 'resources/list')
    const resources = listed.result?.resources as Array<{ uri?: string }>
    const artifactResources = resources.filter((resource) =>
      resource.uri?.startsWith('https://artifactshare.com/a/'),
    )
    expect(artifactResources).toHaveLength(50)
    expect(artifactResources.map((resource) => resource.uri)).not.toContain(
      `https://artifactshare.com/a/${oversized.id}`,
    )
  })

  test.each([
    ['markdown', '# Resource\n\nbody', 'text/markdown'],
    ['html', '<html><body>Resource</body></html>', 'text/html'],
  ] as const)(
    'reads a viewable %s artifact through resources/read',
    async (format, source, mimeType) => {
      const user = await loadMcpUser(db, 'owner-1')
      if (!user) throw new Error('seed failed')
      const published = await uploadShareable(db, user, {
        createdVia: 'web',
        file: buildArtifactFile(source, format),
        visibility: 'private',
        grantEmails: [],
        containerId: null,
      })
      if (published.kind !== 'ok') throw new Error('publish failed')
      storageMock.getArtifact.mockResolvedValue({
        text: async () => source,
        size: source.length,
      })

      const uri = `https://artifactshare.com/a/${published.id}`
      const body = await callMcp(db, 'resources/read', { uri })

      expect(body.error).toBeUndefined()
      expect(body.result?.contents).toEqual([{ uri, mimeType, text: source }])
    },
  )

  test('ignores viewer state when reading an artifact resource URL', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const source = '# Resource with viewer state'
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile(source, 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')
    storageMock.getArtifact.mockResolvedValue({
      text: async () => source,
      size: source.length,
    })

    const uri = `https://artifactshare.com/a/${published.id}?comment=thread-1#message-1`
    const body = await callMcp(db, 'resources/read', { uri })

    expect(body.error).toBeUndefined()
    expect(body.result?.contents).toEqual([
      { uri, mimeType: 'text/markdown', text: source },
    ])
  })

  test('reads a workspace artifact owned by another user', async () => {
    await seedUser(db, { id: 'mate-shared-resource', workspaceId: 'ws-a' })
    const mate = await loadMcpUser(db, 'mate-shared-resource')
    if (!mate) throw new Error('seed failed')
    const source = '# Shared resource'
    const published = await uploadShareable(db, mate, {
      createdVia: 'web',
      file: buildArtifactFile(source, 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')
    storageMock.getArtifact.mockResolvedValue({
      text: async () => source,
      size: source.length,
    })

    const uri = `https://artifactshare.com/a/${published.id}`
    const body = await callMcp(db, 'resources/read', { uri })

    expect(body.error).toBeUndefined()
    expect(body.result?.contents).toEqual([
      { uri, mimeType: 'text/markdown', text: source },
    ])
  })

  test('does not distinguish a hidden artifact from a missing artifact resource', async () => {
    await seedUser(db, { id: 'mate-resource', workspaceId: 'ws-a' })
    const mate = await loadMcpUser(db, 'mate-resource')
    if (!mate) throw new Error('seed failed')
    const published = await uploadShareable(db, mate, {
      createdVia: 'web',
      file: buildArtifactFile('# Private', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    const hidden = await callMcp(db, 'resources/read', {
      uri: `https://artifactshare.com/a/${published.id}`,
    })
    const missing = await callMcp(db, 'resources/read', {
      uri: new URL('/a/not-present', 'https://artifactshare.com').href,
    })

    expect(hidden.error).toEqual(missing.error)
    expect(hidden.error).toEqual({
      code: -32602,
      message: 'Artifact resource is not available.',
    })
    expect(storageMock.getArtifact).not.toHaveBeenCalled()
  })

  test.each(['static_site', 'spa', 'workspace_app'] as const)(
    'refuses the unsupported %s artifact kind as a resource',
    async (artifactKind) => {
      const user = await loadMcpUser(db, 'owner-1')
      if (!user) throw new Error('seed failed')
      const published = await uploadShareable(db, user, {
        createdVia: 'web',
        file: buildArtifactFile('# Bundle', 'markdown'),
        visibility: 'private',
        grantEmails: [],
        containerId: null,
      })
      if (published.kind !== 'ok') throw new Error('publish failed')
      await db
        .updateTable('shareables')
        .set({ artifact_kind: artifactKind })
        .where('id', '=', published.id)
        .execute()
      await db
        .updateTable('versions')
        .set({ artifact_kind: artifactKind })
        .where('shareable_id', '=', published.id)
        .execute()

      const body = await callMcp(db, 'resources/read', {
        uri: `https://artifactshare.com/a/${published.id}`,
      })

      expect(body.error).toEqual({
        code: -32602,
        message: 'Artifact resource type is not supported.',
      })
      expect(storageMock.getArtifact).not.toHaveBeenCalled()
    },
  )

  test('refuses a large artifact resource instead of returning partial content', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Large', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')
    const source = 'x'.repeat(200_001)
    storageMock.getArtifact.mockResolvedValue({
      text: async () => source,
      size: source.length,
    })

    const body = await callMcp(db, 'resources/read', {
      uri: `https://artifactshare.com/a/${published.id}`,
    })

    expect(body.result).toBeUndefined()
    expect(body.error).toEqual({
      code: -32602,
      message: 'Artifact resource exceeds the supported size.',
    })
  })

  test('applies the per-user rate limit to artifact resources', async () => {
    const limiter: RateLimiter = {
      limit: vi.fn().mockResolvedValue({ success: false }),
    }

    const body = await callMcp(
      db,
      'resources/read',
      { uri: new URL('/a/any-id', 'https://artifactshare.com').href },
      { perUser: limiter, perWorkspace: null },
    )

    expect(limiter.limit).toHaveBeenCalledWith({ key: 'mcp:user:owner-1' })
    expect(body.error).toEqual({
      code: -32001,
      message: 'Artifact resource read is rate limited.',
      data: { retry_after_seconds: 60, retry_at: expect.any(String) },
    })
  })

  test('reports unavailable source as a resource protocol error', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Missing source', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')
    storageMock.getArtifact.mockResolvedValue(null)

    const body = await callMcp(db, 'resources/read', {
      uri: `https://artifactshare.com/a/${published.id}`,
    })

    expect(body.error).toEqual({
      code: -32603,
      message: 'Artifact resource content is unavailable.',
    })
  })

  test('publishes an HTML string and reads it back through the list query', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')

    const file = buildArtifactFile(
      '<!DOCTYPE html><html><head><title>Q2 Report</title></head><body><p>hi</p></body></html>',
      inferFormat('<!DOCTYPE html><html></html>'),
    )
    const result = await uploadShareable(db, user, {
      createdVia: 'web',
      file: file,
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return

    const kind = await db
      .selectFrom('shareables')
      .select('artifact_kind')
      .where('id', '=', result.id)
      .executeTakeFirstOrThrow()
    expect(kind.artifact_kind).toBe('html_page')

    const summary = await getOwnedShareableSummary(db, user, result.id)
    expect(summary).toMatchObject({
      id: result.id,
      title: 'Q2 Report',
      visibility: 'workspace',
    })

    const list = await listOwnedShareables(db, user)
    expect(list.map((s) => s.id)).toEqual([result.id])
  })

  test('a markdown string becomes a markdown_page', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')

    const file = buildArtifactFile(
      '# Roadmap\n\nbody',
      inferFormat('# Roadmap'),
    )
    const result = await uploadShareable(db, user, {
      createdVia: 'web',
      file: file,
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    expect(result.kind).toBe('ok')
    if (result.kind !== 'ok') return

    const row = await db
      .selectFrom('shareables')
      .select(['artifact_kind', 'derived_title'])
      .where('id', '=', result.id)
      .executeTakeFirstOrThrow()
    expect(row.artifact_kind).toBe('markdown_page')
    expect(row.derived_title).toBe('Roadmap')
  })

  test('update_artifact replaces the version while keeping the id', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')

    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('<p>v1</p>', 'html'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return

    const updated = await createVersion({
      db,
      user,
      shareableId: published.id,
      file: buildArtifactFile('<p>v2</p>', 'html'),
    })
    expect(updated.kind).toBe('ok')
    if (updated.kind !== 'ok') return

    const current = await db
      .selectFrom('shareables')
      .select('current_version_id')
      .where('id', '=', published.id)
      .executeTakeFirstOrThrow()
    expect(current.current_version_id).toBe(updated.versionId)
  })

  test('append_artifact returns truthful metadata for a non-owner collaborator', async () => {
    await seedUser(db, { id: 'author', workspaceId: 'ws-a' })
    const author = await loadMcpUser(db, 'author')
    if (!author) throw new Error('seed failed')
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: 'owner-1',
        role: 'member',
        status: 'active',
        created_at: NOW,
        updated_at: NOW,
      })
      .execute()
    const published = await uploadShareable(db, author, {
      createdVia: 'web',
      file: buildArtifactFile('# Shared title', 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('setup failed')
    storageMock.getArtifact.mockResolvedValue({
      body: new Blob(['# Shared title']).stream(),
      size: 14,
    })
    const body = await callTool(db, 'append_artifact', {
      id: published.id,
      content: '\nNext',
    })
    expect(body.error).toBeUndefined()
    expect(body.result?.isError).not.toBe(true)
    expect(body.result?.structuredContent).toMatchObject({
      id: published.id,
      title: 'Shared title',
      visibility: 'workspace',
      visibility_label: expect.any(String),
      share_url: `https://artifactshare.com/a/${published.id}`,
      version_id: expect.any(String),
    })
  })

  test('append_artifact appends inline content without a separator', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# First', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return
    storageMock.getArtifact.mockResolvedValue({
      body: new Blob(['# First']).stream(),
      size: 7,
    })

    const body = await callTool(db, 'append_artifact', {
      id: published.id,
      content: '\nSecond',
    })

    expect(body.error).toBeUndefined()
    expect(publishBoundarySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: expect.objectContaining({ kind: 'human' }),
        db,
        target: { kind: 'append', artifactId: published.id },
        content: { kind: 'append', content: '\nSecond' },
        waitUntil: expect.any(Function),
      }),
    )
    const uploaded = storageMock.putArtifact.mock.calls.at(-1)?.[2]
    expect(new TextDecoder().decode(uploaded as ArrayBuffer)).toBe(
      '# First\nSecond',
    )
  })

  test('append_artifact inserts inline HTML before the body close', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const source = '<html><body><p>First</p></body></html>'
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile(source, 'html'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return
    storageMock.getArtifact.mockResolvedValue({
      body: new Blob([source]).stream(),
      size: source.length,
    })

    const body = await callTool(db, 'append_artifact', {
      id: published.id,
      content: '<p>Second</p>',
    })

    expect(body.error).toBeUndefined()
    const uploaded = storageMock.putArtifact.mock.calls.at(-1)?.[2]
    expect(new TextDecoder().decode(uploaded as ArrayBuffer)).toBe(
      '<html><body><p>First</p><p>Second</p></body></html>',
    )
  })

  test('listOwnedShareables honours the limit (the has_more probe)', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')

    for (let i = 0; i < 3; i++) {
      const published = await uploadShareable(db, user, {
        createdVia: 'web',
        file: buildArtifactFile(`<p>n${i}</p>`, 'html'),
        visibility: 'private',
        grantEmails: [],
        containerId: null,
      })
      expect(published.kind).toBe('ok')
    }

    const probe = await listOwnedShareables(db, user, { limit: 2 })
    expect(probe).toHaveLength(2)
    const all = await listOwnedShareables(db, user)
    expect(all).toHaveLength(3)
  })

  test('an ordinary call writes nothing to the log', async () => {
    const warned = vi.spyOn(console, 'warn').mockImplementation(() => {})
    await callMcp(db, 'tools/list', {}, undefined, 'modern')
    expect(warned).not.toHaveBeenCalled()
  })

  test('a 2026-07-28 client discovers the server and gets the same tool result as a 2025 client', async () => {
    const discover = await callMcp(
      db,
      'server/discover',
      {},
      undefined,
      'modern',
    )
    expect(discover.error).toBeUndefined()
    expect(discover.result).toMatchObject({
      supportedVersions: expect.arrayContaining(['2026-07-28']),
      capabilities: { tools: {}, resources: {} },
    })

    const legacy = await callTool(db, 'whoami')
    const modern = await callMcp(
      db,
      'tools/call',
      { name: 'whoami', arguments: {} },
      undefined,
      'modern',
    )
    expect(modern.error).toBeUndefined()
    expect(modern.result?.structuredContent).toEqual(
      legacy.result?.structuredContent,
    )
  })

  test('whoami runs through the SDK and its structuredContent passes the outputSchema', async () => {
    const body = await callTool(db, 'whoami')
    expect(body.error).toBeUndefined()
    const result = body.result as {
      isError?: boolean
      structuredContent?: Record<string, unknown>
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent).toMatchObject({
      connected: true,
      user_id: 'owner-1',
      can_publish: true,
      plan: 'free',
    })
  })

  test('share_artifact runs through the SDK and returns a share link', async () => {
    const body = await callTool(db, 'share_artifact', {
      content: '<!DOCTYPE html><html><head><title>SDK</title></head></html>',
      visibility: 'workspace',
      slack_notify: false,
    })
    expect(body.error).toBeUndefined()
    const result = body.result as {
      isError?: boolean
      structuredContent?: {
        id?: string
        share_url?: string
        visibility?: string
      }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.visibility).toBe('workspace')
    expect(result.structuredContent?.share_url).toMatch(
      /^https:\/\/artifactshare\.com\/a\/.+/,
    )
    expect(publishBoundarySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: expect.objectContaining({
          kind: 'human',
          channel: expect.objectContaining({ via: 'mcp' }),
        }),
        db,
        target: { kind: 'create' },
        destination: { kind: 'home' },
        content: expect.objectContaining({
          kind: 'file',
          path: 'artifact.html',
        }),
        visibility: 'workspace',
        grantEmails: [],
        notify: { slack: false },
      }),
    )
    expect(
      await db
        .selectFrom('activities')
        .select(['actor_user_id', 'client_type', 'client_id', 'type'])
        .where('client_type', 'is not', null)
        .execute(),
    ).toEqual([
      {
        actor_user_id: 'owner-1',
        client_type: 'oauth_client',
        client_id: 'client-1',
        type: 'artifact.publish',
      },
    ])
  })

  test('share_artifact trims a title and truncates it to the cap, counting emoji as one', async () => {
    const body = await callTool(db, 'share_artifact', {
      content: '<!DOCTYPE html><html><head><title>Long</title></head></html>',
      title: `  ${'t'.repeat(MAX_TITLE_OVERRIDE_LENGTH - 1)}📄📄  `,
      visibility: 'workspace',
      slack_notify: false,
    })
    expect(body.error).toBeUndefined()
    const result = body.result as {
      isError?: boolean
      structuredContent?: { title?: string | null }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.title).toBe(
      `${'t'.repeat(MAX_TITLE_OVERRIDE_LENGTH - 1)}📄`,
    )
  })

  test('share_artifact dedups an identical resend instead of duplicating', async () => {
    const args = {
      content: '<!DOCTYPE html><html><head><title>Twice</title></head></html>',
      visibility: 'workspace',
    }
    const first = await callTool(db, 'share_artifact', args)
    const second = await callTool(db, 'share_artifact', args)
    const firstId = (first.result as { structuredContent?: { id?: string } })
      .structuredContent?.id
    const secondId = (second.result as { structuredContent?: { id?: string } })
      .structuredContent?.id
    expect(firstId).toBeTruthy()
    expect(secondId).toBe(firstId)

    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const owned = await listOwnedShareables(db, user)
    expect(owned.map((s) => s.id)).toEqual([firstId])

    const posts = await db
      .selectFrom('mcp_artifact_posts')
      .select(['shareable_id', 'action', 'client_id'])
      .execute()
    expect(posts).toEqual([
      { shareable_id: firstId, action: 'publish', client_id: 'client-1' },
    ])
  })

  test('a changed visibility is a new artifact, not an idempotent resend', async () => {
    const content = '# Same body, different scope'
    const a = await callTool(db, 'share_artifact', {
      content,
      visibility: 'workspace',
    })
    const b = await callTool(db, 'share_artifact', {
      content,
      visibility: 'private',
    })
    const aId = (a.result as { structuredContent?: { id?: string } })
      .structuredContent?.id
    const bId = (b.result as { structuredContent?: { id?: string } })
      .structuredContent?.id
    expect(aId).toBeTruthy()
    expect(bId).toBeTruthy()
    expect(bId).not.toBe(aId)
  })

  test('share_artifact files the artifact under a project and inherits its scope', async () => {
    const projectId = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Launch',
      description: null,
      baseVisibility: 'workspace',
    })
    const body = await callTool(db, 'share_artifact', {
      content: '# Filed under a project',
      project_id: projectId,
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: {
        id?: string
        visibility?: string
        visibility_label?: string
      }
    }
    expect(result.isError).toBeFalsy()
    // No visibility was given, so it inherits the project scope instead of the
    // workspace default an unfiled publish would get.
    expect(result.structuredContent?.visibility).toBe('project')
    expect(result.structuredContent?.visibility_label).toBe('Project')
    const row = await db
      .selectFrom('shareables')
      .select('container_id')
      .where('id', '=', result.structuredContent?.id ?? '')
      .executeTakeFirst()
    expect(row?.container_id).toBe(projectId)
  })

  test('share_artifact into a project still honors an explicit visibility', async () => {
    const projectId = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Restricted',
      description: null,
      baseVisibility: 'workspace',
    })
    const body = await callTool(db, 'share_artifact', {
      content: '# Private inside a project',
      project_id: projectId,
      visibility: 'private',
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { id?: string; visibility?: string }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.visibility).toBe('private')
    const row = await db
      .selectFrom('shareables')
      .select(['container_id', 'visibility'])
      .where('id', '=', result.structuredContent?.id ?? '')
      .executeTakeFirst()
    expect(row?.container_id).toBe(projectId)
    expect(row?.visibility).toBe('private')
  })

  test('share_artifact into a project adds grant_emails on top of the project audience', async () => {
    const projectId = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Closed',
      description: null,
      baseVisibility: 'private',
    })
    await seedUser(db, { id: 'grantee-1', workspaceId: 'ws-a' })
    await seedUser(db, { id: 'bystander-1', workspaceId: 'ws-a' })
    const body = await callTool(db, 'share_artifact', {
      content: '# Project doc with a guest',
      project_id: projectId,
      grant_emails: ['grantee-1@example.com'],
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { id?: string; visibility?: string }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.visibility).toBe('project')
    const id = result.structuredContent?.id ?? ''
    const opens = async (viewerUserId: string) =>
      (await openShareable(db, { shareableId: id, viewerUserId, now: NOW }))
        .kind
    await expect(opens('grantee-1')).resolves.toBe('open')
    await expect(opens('bystander-1')).resolves.toBe('denied')
  })

  test('share_artifact into a project keeps an explicit private with grant_emails', async () => {
    const projectId = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Open',
      description: null,
      baseVisibility: 'workspace',
    })
    await seedUser(db, { id: 'grantee-2', workspaceId: 'ws-a' })
    await seedUser(db, { id: 'bystander-2', workspaceId: 'ws-a' })
    const body = await callTool(db, 'share_artifact', {
      content: '# Only for one person',
      project_id: projectId,
      visibility: 'private',
      grant_emails: ['grantee-2@example.com'],
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { id?: string; visibility?: string }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.visibility).toBe('private')
    const id = result.structuredContent?.id ?? ''
    const opens = async (viewerUserId: string) =>
      (await openShareable(db, { shareableId: id, viewerUserId, now: NOW }))
        .kind
    await expect(opens('grantee-2')).resolves.toBe('open')
    await expect(opens('bystander-2')).resolves.toBe('denied')
  })

  test('share_artifact rejects project visibility without a project_id', async () => {
    const body = await callTool(db, 'share_artifact', {
      content: '# No project',
      visibility: 'project',
    })
    const payload = errorPayload(body)
    expect(payload.code).toBe('invalid-visibility')
    expect(payload.recoverable_by).toBe('agent')
    const written = await db.selectFrom('shareables').select('id').execute()
    expect(written).toEqual([])
  })

  test('edit_artifact sets project visibility on an artifact in a project', async () => {
    const projectId = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Launch',
      description: null,
      baseVisibility: 'workspace',
    })
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Filed doc', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: projectId,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    const body = await callTool(db, 'edit_artifact', {
      id: published.id,
      visibility: 'project',
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { project_id?: string | null; visibility?: string }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.visibility).toBe('project')
    expect(result.structuredContent?.project_id).toBe(projectId)
  })

  test('edit_artifact rejects project visibility for an unfiled artifact', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Loose doc', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    const body = await callTool(db, 'edit_artifact', {
      id: published.id,
      visibility: 'project',
    })
    expect(errorPayload(body).code).toBe('invalid-visibility')
    const row = await db
      .selectFrom('shareables')
      .select('visibility')
      .where('id', '=', published.id)
      .executeTakeFirst()
    expect(row?.visibility).toBe('private')
  })

  test('share_artifact rejects a project_id that is not a project in the workspace', async () => {
    const body = await callTool(db, 'share_artifact', {
      content: '# Nowhere',
      project_id: 'no-such-project',
    })
    const payload = errorPayload(body)
    expect(payload.code).toBe('invalid-destination')
    expect(payload.recoverable_by).toBe('agent')
  })

  test('share_artifact cannot file into another workspace project', async () => {
    await seedWorkspace(db, { id: 'ws-b', hd: 'other.com' })
    await seedUser(db, { id: 'other-1', workspaceId: 'ws-b' })
    const foreignProject = await createTestProject(db, 'ws-b', 'other-1', {
      name: 'Theirs',
      description: null,
      baseVisibility: 'workspace',
    })
    const body = await callTool(db, 'share_artifact', {
      content: '# Cross-workspace',
      project_id: foreignProject,
    })
    expect(errorPayload(body).code).toBe('invalid-destination')
    // The rejection must happen before any write — no artifact may leak into
    // either workspace.
    const leaked = await db.selectFrom('shareables').select('id').execute()
    expect(leaked).toEqual([])
  })

  test('edit_artifact files an unfiled artifact into a project', async () => {
    const projectId = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Launch',
      description: null,
      baseVisibility: 'workspace',
    })
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Loose doc', 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    const body = await callTool(db, 'edit_artifact', {
      id: published.id,
      project_id: projectId,
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { project_id?: string | null; visibility?: string }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.project_id).toBe(projectId)
    // Filing a workspace-visible artifact under a project leaves its scope alone.
    expect(result.structuredContent?.visibility).toBe('workspace')
    const row = await db
      .selectFrom('shareables')
      .select('container_id')
      .where('id', '=', published.id)
      .executeTakeFirst()
    expect(row?.container_id).toBe(projectId)
  })

  test('edit_artifact returns a project artifact to the inbox and narrows its scope', async () => {
    const projectId = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Launch',
      description: null,
      baseVisibility: 'workspace',
    })
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Filed, then unfiled', 'markdown'),
      visibility: 'project',
      grantEmails: [],
      containerId: projectId,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    // An empty project_id is the explicit "return to the unfiled inbox" signal;
    // omitting it would leave the location unchanged.
    const body = await callTool(db, 'edit_artifact', {
      id: published.id,
      project_id: '',
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: {
        project_id?: string | null
        visibility?: string
        visibility_label?: string
      }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.project_id).toBeNull()
    // The inbox has no audience to inherit from, so a project-scoped artifact
    // can't stay 'project' — it narrows to private, never wider.
    expect(result.structuredContent?.visibility).toBe('private')
    expect(result.structuredContent?.visibility_label).toBe('Specific')
    const row = await db
      .selectFrom('shareables')
      .leftJoin('artifact_containers as c', 'c.id', 'shareables.container_id')
      .select(['shareables.visibility as visibility', 'c.kind as kind'])
      .where('shareables.id', '=', published.id)
      .executeTakeFirst()
    expect(row?.visibility).toBe('private')
    expect(row?.kind).toBe('inbox')
  })

  test('edit_artifact filing a private artifact into a company-wide project keeps it private', async () => {
    const projectId = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Everyone in this workspace',
      description: null,
      baseVisibility: 'workspace',
    })
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Kept private', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    const body = await callTool(db, 'edit_artifact', {
      id: published.id,
      project_id: projectId,
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { visibility?: string; audience?: unknown }
    }
    expect(result.isError).toBeFalsy()
    // Filing a private artifact into a workspace-wide project must not widen
    // it to 'workspace' or to the project; the agent gets a way to share it.
    expect(result.structuredContent?.visibility).toBe('private')
    expect(result.structuredContent).toMatchObject({
      audience: {
        kind: 'kept_private',
        reason: 'workspace_project',
        hint: expect.stringContaining(
          'call edit_artifact with visibility "project"',
        ),
      },
    })
    const row = await db
      .selectFrom('shareables')
      .select('visibility')
      .where('id', '=', published.id)
      .executeTakeFirst()
    expect(row?.visibility).toBe('private')
  })

  test.each([
    [
      'shares a private artifact with a members-only project',
      {},
      'project',
      { kind: 'adopted_project', from: 'private' },
    ],
    [
      'keeps it private when visibility private is passed',
      { visibility: 'private' },
      'private',
      { kind: 'kept_private', reason: 'requested' },
    ],
  ])('edit_artifact %s', async (_name, extra, visibility, audience) => {
    const projectId = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Members only',
      description: null,
      baseVisibility: 'private',
    })
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Members', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    const body = await callTool(db, 'edit_artifact', {
      id: published.id,
      project_id: projectId,
      ...extra,
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { visibility?: string; audience?: unknown }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent).toMatchObject({ visibility, audience })
  })

  test.each([
    ['title', { title: 'Renamed' }],
    ['add_emails', { add_emails: ['someone@example.com'] }],
  ])(
    'edit_artifact naming the current project with %s keeps a private artifact private',
    async (_name, extra) => {
      const projectId = await createTestProject(db, 'ws-a', 'owner-1', {
        name: 'Members only',
        description: null,
        baseVisibility: 'private',
      })
      const user = await loadMcpUser(db, 'owner-1')
      if (!user) throw new Error('seed failed')
      const published = await uploadShareable(db, user, {
        createdVia: 'web',
        file: buildArtifactFile('# Secret', 'markdown'),
        visibility: 'private',
        grantEmails: [],
        containerId: projectId,
      })
      if (published.kind !== 'ok') throw new Error('publish failed')
      const body = await callTool(db, 'edit_artifact', {
        id: published.id,
        project_id: projectId,
        ...extra,
      })
      const result = body.result as {
        isError?: boolean
        structuredContent?: { visibility?: string; audience?: unknown }
      }
      expect(result.isError).toBeFalsy()
      expect(result.structuredContent).toMatchObject({
        visibility: 'private',
        audience: { kind: 'unchanged' },
      })
    },
  )

  test('edit_artifact sets project visibility for an artifact in a project', async () => {
    const projectId = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Everyone',
      description: null,
      baseVisibility: 'workspace',
    })
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Opt in', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: projectId,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    const body = await callTool(db, 'edit_artifact', {
      id: published.id,
      visibility: 'project',
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { visibility?: string }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.visibility).toBe('project')
    expect(result.structuredContent).not.toHaveProperty('audience')
  })

  test('edit_artifact moves an artifact between projects and keeps the project scope', async () => {
    const projectA = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'A',
      description: null,
      baseVisibility: 'workspace',
    })
    const projectB = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'B',
      description: null,
      baseVisibility: 'private',
    })
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Reparented', 'markdown'),
      visibility: 'project',
      grantEmails: [],
      containerId: projectA,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    const body = await callTool(db, 'edit_artifact', {
      id: published.id,
      project_id: projectB,
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { project_id?: string | null; visibility?: string }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.project_id).toBe(projectB)
    // project → project keeps 'project'; the destination project's audience now
    // applies, but the stored scope value is unchanged.
    expect(result.structuredContent?.visibility).toBe('project')
    const row = await db
      .selectFrom('shareables')
      .select('container_id')
      .where('id', '=', published.id)
      .executeTakeFirst()
    expect(row?.container_id).toBe(projectB)
  })

  test('edit_artifact rejects a project_id that is not a project in the workspace', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Stays put', 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    const body = await callTool(db, 'edit_artifact', {
      id: published.id,
      project_id: 'no-such-project',
    })
    expect(errorPayload(body).code).toBe('invalid-destination')
    // A rejected move must not relocate the artifact.
    const row = await db
      .selectFrom('shareables')
      .leftJoin('artifact_containers as c', 'c.id', 'shareables.container_id')
      .select('c.kind as kind')
      .where('shareables.id', '=', published.id)
      .executeTakeFirst()
    expect(row?.kind).toBe('inbox')
  })

  test('edit_artifact cannot move an artifact owned by another member', async () => {
    await seedUser(db, { id: 'mate-1', workspaceId: 'ws-a' })
    const mate = await loadMcpUser(db, 'mate-1')
    if (!mate) throw new Error('seed failed')
    const projectId = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Launch',
      description: null,
      baseVisibility: 'workspace',
    })
    const theirs = await uploadShareable(db, mate, {
      createdVia: 'web',
      file: buildArtifactFile('# Theirs', 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    if (theirs.kind !== 'ok') throw new Error('publish failed')

    // owner-1 (the callTool identity) is not a workspace admin, so they can only
    // move artifacts they own; a co-member's file is reported not-found.
    const body = await callTool(db, 'edit_artifact', {
      id: theirs.id,
      project_id: projectId,
    })
    expect(errorPayload(body).code).toBe('not-found')
    const row = await db
      .selectFrom('shareables')
      .leftJoin('artifact_containers as c', 'c.id', 'shareables.container_id')
      .select('c.kind as kind')
      .where('shareables.id', '=', theirs.id)
      .executeTakeFirst()
    expect(row?.kind).toBe('inbox')
  })

  test('edit_artifact renames an artifact and reports the new title', async () => {
    const { id } = await publishOwnerDoc('# Original\n\nbody')
    const body = await callTool(db, 'edit_artifact', { id, title: 'Renamed' })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { title?: string }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.title).toBe('Renamed')
    const row = await db
      .selectFrom('shareables')
      .select('title_override')
      .where('id', '=', id)
      .executeTakeFirst()
    expect(row?.title_override).toBe('Renamed')
  })

  test('edit_artifact clears the title override when passed an empty string', async () => {
    const { id } = await publishOwnerDoc('# Derived heading\n\nbody')
    await callTool(db, 'edit_artifact', { id, title: 'Override' })
    const body = await callTool(db, 'edit_artifact', { id, title: '' })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { title?: string }
    }
    expect(result.isError).toBeFalsy()
    // Cleared override falls back to the content-derived title, not '' .
    expect(result.structuredContent?.title).toBe('Derived heading')
    const row = await db
      .selectFrom('shareables')
      .select('title_override')
      .where('id', '=', id)
      .executeTakeFirst()
    expect(row?.title_override).toBeNull()
  })

  test('edit_artifact widens a private artifact to the whole workspace', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Private then shared', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    const body = await callTool(db, 'edit_artifact', {
      id: published.id,
      visibility: 'workspace',
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { visibility?: string }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.visibility).toBe('workspace')
    const row = await db
      .selectFrom('shareables')
      .select('visibility')
      .where('id', '=', published.id)
      .executeTakeFirst()
    expect(row?.visibility).toBe('workspace')
  })

  test('edit_artifact adds and removes specific viewers', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Shared with people', 'markdown'),
      visibility: 'private',
      grantEmails: ['early@example.com'],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    const body = await callTool(db, 'edit_artifact', {
      id: published.id,
      add_emails: ['added@example.com'],
      remove_emails: ['early@example.com'],
    })
    const result = body.result as { isError?: boolean }
    expect(result.isError).toBeFalsy()
    const grants = await db
      .selectFrom('shareable_grants')
      .select('granted_email')
      .where('shareable_id', '=', published.id)
      .execute()
    const emails = grants.map((g) => g.granted_email)
    expect(emails).toContain('added@example.com')
    expect(emails).not.toContain('early@example.com')
  })

  test('edit_artifact applies a rename, a scope change, and a move in one call', async () => {
    const projectId = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Launch',
      description: null,
      baseVisibility: 'workspace',
    })
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Everything at once', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    const body = await callTool(db, 'edit_artifact', {
      id: published.id,
      title: 'Launch plan',
      visibility: 'workspace',
      project_id: projectId,
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: {
        title?: string
        visibility?: string
        project_id?: string | null
      }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.title).toBe('Launch plan')
    // The explicit visibility wins over the move's default handling.
    expect(result.structuredContent?.visibility).toBe('workspace')
    expect(result.structuredContent?.project_id).toBe(projectId)
    const row = await db
      .selectFrom('shareables')
      .select(['container_id', 'visibility', 'title_override'])
      .where('id', '=', published.id)
      .executeTakeFirst()
    expect(row?.container_id).toBe(projectId)
    expect(row?.visibility).toBe('workspace')
    expect(row?.title_override).toBe('Launch plan')
  })

  test('edit_artifact with no fields leaves the artifact unchanged', async () => {
    const { id } = await publishOwnerDoc('# Untouched\n\nbody')
    const body = await callTool(db, 'edit_artifact', { id })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { project_id?: string | null; visibility?: string }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.project_id).toBeNull()
    expect(result.structuredContent?.visibility).toBe('workspace')
  })

  test('edit_artifact reports not-found for an artifact the caller does not own', async () => {
    const body = await callTool(db, 'edit_artifact', {
      id: 'no-such-id',
      title: 'Nope',
    })
    expect(errorPayload(body).code).toBe('not-found')
  })

  test('delete_artifact removes an owned artifact and its versions', async () => {
    const { id } = await publishOwnerDoc('# Disposable\n\nbody')
    const body = await callTool(db, 'delete_artifact', { id })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { id?: string; deleted?: boolean }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent).toEqual({ id, deleted: true })
    const rows = await db
      .selectFrom('shareables')
      .select('id')
      .where('id', '=', id)
      .execute()
    expect(rows).toEqual([])
    const versions = await db
      .selectFrom('versions')
      .select('id')
      .where('shareable_id', '=', id)
      .execute()
    expect(versions).toEqual([])
  })

  test('delete_artifact reports not-found for an unknown id', async () => {
    const body = await callTool(db, 'delete_artifact', { id: 'no-such-id' })
    expect(errorPayload(body).code).toBe('not-found')
  })

  test('delete_artifact cannot delete an artifact owned by another member', async () => {
    await seedUser(db, { id: 'mate-2', workspaceId: 'ws-a' })
    const mate = await loadMcpUser(db, 'mate-2')
    if (!mate) throw new Error('seed failed')
    const theirs = await uploadShareable(db, mate, {
      createdVia: 'web',
      file: buildArtifactFile('# Theirs', 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    if (theirs.kind !== 'ok') throw new Error('publish failed')

    const body = await callTool(db, 'delete_artifact', { id: theirs.id })
    expect(errorPayload(body).code).toBe('not-found')
    // The co-member's artifact must survive the rejected delete.
    const rows = await db
      .selectFrom('shareables')
      .select('id')
      .where('id', '=', theirs.id)
      .execute()
    expect(rows).toEqual([{ id: theirs.id }])
  })

  test('update_artifact records an update post for the audit trail', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('<p>v1</p>', 'html'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return

    const body = await callTool(db, 'update_artifact', {
      id: published.id,
      content: '<p>v2</p>',
    })
    expect(body.error).toBeUndefined()
    expect(publishBoundarySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        actor: expect.objectContaining({
          kind: 'human',
          channel: expect.objectContaining({ via: 'mcp' }),
        }),
        db,
        target: { kind: 'update', artifactId: published.id },
        content: expect.objectContaining({
          kind: 'file',
          path: 'artifact.md',
        }),
        waitUntil: expect.any(Function),
      }),
    )

    const posts = await db
      .selectFrom('mcp_artifact_posts')
      .select(['shareable_id', 'action', 'client_id'])
      .where('action', '=', 'update')
      .execute()
    expect(posts).toEqual([
      { shareable_id: published.id, action: 'update', client_id: 'client-1' },
    ])
  })

  test('list_artifacts full-text search keeps grouped excerpts and empty guidance through the SDK', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const artifact = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('<p>body needle</p>', 'html'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    if (!('id' in artifact)) throw new Error('fixture upload failed')
    searchIndexMock.search.mockResolvedValue({
      items: [
        {
          id: artifact.id,
          tier: 'all',
          rank: 1,
          activityAt: '2026-09-15T00:00:00.000Z',
        },
      ],
      nextCursor: null,
      visibilityProtocol: 2,
      activeDocumentCount: 1,
    })
    searchIndexMock.groupMembers.mockResolvedValue({
      items: [],
      nextCursor: null,
      visibilityProtocol: 2,
    })
    searchIndexMock.details.mockResolvedValue([
      { id: artifact.id, path: 'index.html', excerpt: 'body needle' },
    ])
    const found = await callTool(db, 'list_artifacts', { q: 'needle' })
    expect(found.result).toMatchObject({
      structuredContent: {
        artifacts: [
          {
            id: artifact.id,
            excerpt: 'body needle',
            owner_user_id: 'owner-1',
            group_size: 1,
            group_size_relation: 'eq',
          },
        ],
        total: { value: 1, relation: 'eq' },
      },
    })
    expect(searchIndexMock.search).toHaveBeenCalledWith(
      expect.objectContaining({ query: 'needle' }),
    )
    const numericPeriod = await callTool(db, 'list_artifacts', {
      q: 'needle',
      date_field: 'updated',
      days: 7,
    })
    expect(numericPeriod.result?.isError).not.toBe(true)
    expect(numericPeriod.result?.structuredContent).toHaveProperty('total')
    const logs = await db.selectFrom('search_logs').select('source').execute()
    expect(logs).toContainEqual({ source: 'mcp' })
    searchIndexMock.search.mockResolvedValue({
      items: [],
      nextCursor: null,
      visibilityProtocol: 2,
      activeDocumentCount: 1,
    })
    const empty = await callTool(db, 'list_artifacts', { q: 'absent' })
    expect(empty.result).toMatchObject({
      structuredContent: {
        artifacts: [],
        search_hint:
          'Rephrase the query and search again before concluding that nothing exists.',
      },
    })
    expect(JSON.stringify(empty.result?.content)).toContain(
      'Rephrase the query',
    )
    searchIndexMock.search.mockResolvedValue({
      error: { code: 'search_capacity_exceeded' },
    })
    const capacity = await callTool(db, 'list_artifacts', { q: 'broad' })
    expect(capacity.result?.isError).toBe(true)
    expect(JSON.stringify(capacity.result?.content)).toContain(
      'search_capacity_exceeded',
    )
    expect(JSON.stringify(capacity.result?.content)).toContain(
      'Narrow the query',
    )
    await db
      .updateTable('search_actor_daily_usage')
      .set({ requests: 1000 })
      .where('actor_id', '=', 'owner-1')
      .execute()
    searchIndexMock.search.mockClear()
    const limited = await callTool(db, 'list_artifacts', { q: 'needle' })
    expect(limited.result?.isError).toBe(true)
    const content = JSON.stringify(limited.result?.content)
    expect(content).toContain('search_daily_limit_exceeded')
    expect(content).toContain('retry_at')
    expect(content).toContain('Wait until')
    expect(searchIndexMock.search).not.toHaveBeenCalled()
    const titles = await callTool(db, 'list_artifacts', { query: 'needle' })
    expect(titles.result?.isError).not.toBe(true)
  })

  test('list_artifacts runs through the SDK on normal data', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('<p>a</p>', 'html'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    const body = await callTool(db, 'list_artifacts')
    expect(body.error).toBeUndefined()
    const result = body.result as {
      isError?: boolean
      structuredContent?: { artifacts?: unknown[]; has_more?: boolean }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.artifacts).toHaveLength(1)
  })

  type ListArtifactEntry = {
    id?: string
    title?: string
    project_id?: string | null
  }

  function listArtifacts(body: {
    result?: Record<string, unknown>
  }): ListArtifactEntry[] {
    const result = body.result as {
      isError?: boolean
      structuredContent?: { artifacts?: ListArtifactEntry[] }
    }
    expect(result.isError).toBeFalsy()
    return result.structuredContent?.artifacts ?? []
  }

  test('list_artifacts filters by project and reports placement', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const projectId = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Filed',
      description: null,
      baseVisibility: 'workspace',
    })
    const filed = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Filed doc', 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: projectId,
    })
    if (filed.kind !== 'ok') throw new Error('publish failed')
    const loose = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Loose doc', 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    if (loose.kind !== 'ok') throw new Error('publish failed')

    const inProject = listArtifacts(
      await callTool(db, 'list_artifacts', { project_id: projectId }),
    )
    expect(inProject.map((a) => a.id)).toEqual([filed.id])
    expect(inProject[0]?.project_id).toBe(projectId)

    const inInbox = listArtifacts(
      await callTool(db, 'list_artifacts', { project_id: '' }),
    )
    expect(inInbox.map((a) => a.id)).toEqual([loose.id])
    expect(inInbox[0]?.project_id).toBeNull()

    const all = listArtifacts(await callTool(db, 'list_artifacts'))
    expect(all.map((a) => a.id).sort()).toEqual([filed.id, loose.id].sort())
  })

  test('list_artifacts searches titles case-insensitively', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const report = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Quarterly Report', 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    if (report.kind !== 'ok') throw new Error('publish failed')
    const notes = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Meeting Notes', 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    if (notes.kind !== 'ok') throw new Error('publish failed')

    const matches = listArtifacts(
      await callTool(db, 'list_artifacts', { query: 'report' }),
    )
    expect(matches.map((a) => a.id)).toEqual([report.id])
  })

  test('list_artifacts with project_id includes other members artifacts with owner_email', async () => {
    await seedUser(db, { id: 'mate-9', workspaceId: 'ws-a' })
    const owner = await loadMcpUser(db, 'owner-1')
    const mate = await loadMcpUser(db, 'mate-9')
    if (!owner || !mate) throw new Error('seed failed')
    const projectId = await createTestProject(db, 'ws-a', 'mate-9', {
      name: 'Shared work',
      description: null,
      baseVisibility: 'workspace',
    })
    const theirs = await uploadShareable(db, mate, {
      createdVia: 'web',
      file: buildArtifactFile('# Their doc', 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: projectId,
    })
    if (theirs.kind !== 'ok') throw new Error('publish failed')

    const inProject = listArtifacts(
      await callTool(db, 'list_artifacts', { project_id: projectId }),
    )
    expect(inProject.map((a) => a.id)).toEqual([theirs.id])
    expect(
      (inProject[0] as { owner_email?: string } | undefined)?.owner_email,
    ).toBe('mate-9@example.com')

    // Negative control: the unfiltered listing stays owner-scoped.
    const all = listArtifacts(await callTool(db, 'list_artifacts'))
    expect(all.map((a) => a.id)).not.toContain(theirs.id)
  })

  test('list_artifacts rejects an invalid cursor as a tool error', async () => {
    const body = await callTool(db, 'list_artifacts', { cursor: 'broken' })
    expect((body.result as { isError?: boolean }).isError).toBe(true)
    const error = errorPayload(body)
    expect(error.code).toBe('validation_failed')
    expect(error.recoverable_by).toBe('agent')
  })

  test('list_artifacts treats LIKE wildcards in the query literally', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const literal = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# 100% complete', 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    if (literal.kind !== 'ok') throw new Error('publish failed')
    await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Half done', 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })

    // '%' must match a literal percent, not act as a wildcard.
    const matches = listArtifacts(
      await callTool(db, 'list_artifacts', { query: '100%' }),
    )
    expect(matches.map((a) => a.id)).toEqual([literal.id])
  })

  test('get_artifact reads back the markdown source the agent can round-trip', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Title\n\nbody', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return

    storageMock.getArtifact.mockResolvedValue({
      text: async () => '# Title\n\nbody',
      size: 13,
    })
    const body = await callTool(db, 'get_artifact', { id: published.id })
    expect(body.error).toBeUndefined()
    const result = body.result as {
      isError?: boolean
      structuredContent?: {
        format?: string
        content?: string
        truncated?: boolean
        size_bytes?: number
        version_id?: string
      }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent).toMatchObject({
      format: 'markdown',
      content: '# Title\n\nbody',
      truncated: false,
      size_bytes: 13,
    })
    expect(result.structuredContent?.version_id).toBeTruthy()
  })

  for (const owner of [true, false]) {
    for (const format of ['markdown', 'html'] as const) {
      test(`get_artifact selects old published ${format} for owner=${owner} beyond history cap`, async () => {
        if (!owner) await seedUser(db, { id: 'mate-7', workspaceId: 'ws-a' })
        const user = await loadMcpUser(db, owner ? 'owner-1' : 'mate-7')
        if (!user) throw new Error('seed failed')
        const published = await uploadShareable(db, user, {
          createdVia: 'web',
          file: buildArtifactFile('original source', format),
          visibility: 'workspace',
          grantEmails: [],
          containerId: null,
        })
        if (published.kind !== 'ok') throw new Error('publish failed')
        const old = await db
          .selectFrom('versions')
          .selectAll()
          .where('shareable_id', '=', published.id)
          .executeTakeFirstOrThrow()
        // More than 50 newer publications must not bound explicit selection.
        for (let i = 0; i < 51; i++) {
          await db
            .insertInto('versions')
            .values({
              id: `newer-${i}`,
              shareable_id: published.id,
              artifact_kind:
                format === 'markdown' ? 'html_page' : 'markdown_page',
              status: 'published',
              entrypoint_path: '/index.html',
              r2_key: `newer-key-${i}`,
              size_bytes: 3,
              sha256: 'hash',
              created_by_id: user.id,
              created_at: new Date(
                Date.parse(old.created_at) + 86400000,
              ).toISOString(),
              published_at: new Date(
                Date.parse(old.created_at) + 86400000,
              ).toISOString(),
            })
            .execute()
        }
        await db
          .updateTable('shareables')
          .set({
            current_version_id: 'newer-50',
            artifact_kind:
              format === 'markdown' ? 'html_page' : 'markdown_page',
          })
          .where('id', '=', published.id)
          .execute()
        storageMock.getArtifact.mockImplementation(
          async (_bucket: unknown, key: string) => ({
            text: async () => (key === old.r2_key ? 'original source' : 'new'),
            size: key === old.r2_key ? 15 : 3,
          }),
        )
        const body = await callTool(db, 'get_artifact', {
          id: published.id,
          version_id: old.id,
          include: ['versions'],
        })
        const result = body.result as {
          isError?: boolean
          structuredContent?: Record<string, unknown>
        }
        expect(result.isError).toBeFalsy()
        expect(result.structuredContent).toMatchObject({
          version_id: old.id,
          format,
          content: 'original source',
        })
        if (!owner)
          expect(result.structuredContent).not.toHaveProperty('versions')
        const other = await uploadShareable(db, user, {
          createdVia: 'web',
          file: buildArtifactFile('other source', format),
          visibility: 'workspace',
          grantEmails: [],
          containerId: null,
        })
        if (other.kind !== 'ok') throw new Error('publish failed')
        const foreign = await db
          .selectFrom('versions')
          .select('id')
          .where('shareable_id', '=', other.id)
          .executeTakeFirstOrThrow()
        const unknown = await callTool(db, 'get_artifact', {
          id: published.id,
          version_id: 'unknown',
        })
        const missing = await callTool(db, 'get_artifact', {
          id: published.id,
          version_id: foreign.id,
        })
        expect(errorPayload(unknown).code).toBe('not-found')
        expect(errorPayload(missing)).toEqual(errorPayload(unknown))
        for (const status of ['uploading', 'failed'] as const) {
          await db
            .updateTable('versions')
            .set({ status })
            .where('id', '=', old.id)
            .execute()
          expect(
            errorPayload(
              await callTool(db, 'get_artifact', {
                id: published.id,
                version_id: old.id,
              }),
            ).code,
          ).toBe('not-found')
        }
        await db
          .updateTable('versions')
          .set({ status: 'published', published_at: null })
          .where('id', '=', old.id)
          .execute()
        expect(
          errorPayload(
            await callTool(db, 'get_artifact', {
              id: published.id,
              version_id: old.id,
            }),
          ).code,
        ).toBe('not-found')
        await db
          .insertInto('version_retention_tombstones')
          .values({
            version_id: 'removed',
            shareable_id: published.id,
            version_number: 100,
            removed_at: '2026-10-01',
          })
          .execute()
        const removed = await callTool(db, 'get_artifact', {
          id: published.id,
          version_id: 'removed',
        })
        expect(removed.result).toMatchObject({ isError: true })
        expect(errorPayload(removed)).toMatchObject({
          code: 'version-removed',
          hint: expect.stringContaining('Omit version_id'),
        })
      })
    }
  }
  test('get_artifact paginates a large source via offset and next_offset', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const big = `${'x'.repeat(200_000)}tail`
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile(big, 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return

    storageMock.getArtifact.mockResolvedValue({
      text: async () => big,
      size: big.length,
    })

    const first = await callTool(db, 'get_artifact', { id: published.id })
    const firstResult = first.result as {
      structuredContent?: {
        content?: string
        truncated?: boolean
        next_offset?: number | null
      }
    }
    expect(firstResult.structuredContent?.truncated).toBe(true)
    expect(firstResult.structuredContent?.content).toHaveLength(200_000)
    expect(firstResult.structuredContent?.next_offset).toBe(200_000)

    const second = await callTool(db, 'get_artifact', {
      id: published.id,
      offset: 200_000,
    })
    const secondResult = second.result as {
      structuredContent?: {
        content?: string
        truncated?: boolean
        next_offset?: number | null
      }
    }
    expect(secondResult.structuredContent?.content).toBe('tail')
    expect(secondResult.structuredContent?.truncated).toBe(false)
    expect(secondResult.structuredContent?.next_offset).toBeNull()
  })

  test('get_artifact returns html source for an html_page', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile(
        '<!DOCTYPE html><html><head><title>T</title></head><body>hi</body></html>',
        'html',
      ),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return

    storageMock.getArtifact.mockResolvedValue({
      text: async () => '<html>hi</html>',
      size: 15,
    })
    const body = await callTool(db, 'get_artifact', { id: published.id })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { format?: string }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.format).toBe('html')
  })

  test('get_artifact refuses a multi-file bundle kind', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# x', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return
    // Promote the shareable and its current version to a bundle kind without
    // building a real bundle — the tool must refuse it before touching R2.
    await db
      .updateTable('shareables')
      .set({ artifact_kind: 'static_site' })
      .where('id', '=', published.id)
      .execute()
    await db
      .updateTable('versions')
      .set({ artifact_kind: 'static_site' })
      .where('shareable_id', '=', published.id)
      .execute()

    const body = await callTool(db, 'get_artifact', { id: published.id })
    expect(errorPayload(body).code).toBe('unsupported-kind')
    expect(storageMock.getArtifact).not.toHaveBeenCalled()
  })

  test('get_artifact refuses an uploaded MP4 with download guidance', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    // A synthetic ftyp header: uploaded as one video original.
    const mp4 = new Uint8Array([
      0,
      0,
      0,
      0x18,
      ...new TextEncoder().encode('ftypisom'),
      0xff,
    ])
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: new File([mp4], 'demo.mp4', { type: 'video/mp4' }),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    expect(published).toMatchObject({ kind: 'ok', artifactKind: 'video' })
    if (published.kind !== 'ok') return
    storageMock.getArtifact.mockClear()

    const body = await callTool(db, 'get_artifact', { id: published.id })
    const error = errorPayload(body)
    expect(error.code).toBe('unsupported-kind')
    expect(error.message).toMatch(/is a video.*download the original file/)
    // Never decoded as text.
    expect(storageMock.getArtifact).not.toHaveBeenCalled()
  })

  test('get_artifact returns not-found for an id you cannot view', async () => {
    const body = await callTool(db, 'get_artifact', { id: 'nope' })
    expect(errorPayload(body).code).toBe('not-found')
  })

  test('preview_artifact returns portable card metadata for a viewable artifact', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Title\n\nbody', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return

    const body = await callTool(db, 'preview_artifact', { id: published.id })
    expect(body.error).toBeUndefined()
    const result = body.result as {
      isError?: boolean
      content?: Array<{ text?: string }>
      structuredContent?: {
        id?: string
        share_url?: string
        title?: string | null
        artifact_kind?: string
        locale?: string
      }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.id).toBe(published.id)
    expect(result.structuredContent?.share_url).toBe(
      `https://artifactshare.com/a/${published.id}`,
    )
    expect(result.structuredContent?.artifact_kind).toBe('markdown_page')
    expect(result.structuredContent).not.toHaveProperty('preview_url')
    expect(typeof result.structuredContent?.locale).toBe('string')
    const text = result.content?.[0]?.text ?? ''
    expect(text).not.toContain('.sandbox.')
    expect(text).not.toContain('t=')
  })

  test('preview_artifact returns card metadata for a multi-file bundle', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# x', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return
    await db
      .updateTable('shareables')
      .set({ artifact_kind: 'static_site' })
      .where('id', '=', published.id)
      .execute()
    await db
      .updateTable('versions')
      .set({ artifact_kind: 'static_site' })
      .where('shareable_id', '=', published.id)
      .execute()

    const body = await callTool(db, 'preview_artifact', { id: published.id })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { share_url?: string; artifact_kind?: string }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.share_url).toBe(
      `https://artifactshare.com/a/${published.id}`,
    )
    expect(result.structuredContent?.artifact_kind).toBe('static_site')
    expect(result.structuredContent).not.toHaveProperty('preview_url')
  })

  test('preview_artifact preserves an unknown artifact kind for card fallback', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# x', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return
    await db
      .updateTable('shareables')
      .set({ artifact_kind: 'legacy_kind' as ArtifactKind })
      .where('id', '=', published.id)
      .execute()
    await db
      .updateTable('versions')
      .set({ artifact_kind: 'legacy_kind' as ArtifactKind })
      .where('shareable_id', '=', published.id)
      .execute()

    const body = await callTool(db, 'preview_artifact', { id: published.id })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { artifact_kind?: string }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.artifact_kind).toBe('legacy_kind')
  })

  test('preview_artifact returns not-found for an id you cannot view', async () => {
    const body = await callTool(db, 'preview_artifact', { id: 'nope' })
    expect(errorPayload(body).code).toBe('not-found')
  })

  test('get_artifact include versions lists history and flags the current version', async () => {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('<p>v1</p>', 'html'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return
    const updated = await createVersion({
      db,
      user,
      shareableId: published.id,
      file: buildArtifactFile('<p>v2</p>', 'html'),
      label: 'Restructured',
    })
    expect(updated.kind).toBe('ok')
    if (updated.kind !== 'ok') return

    storageMock.getArtifact.mockResolvedValue({
      text: async () => '<p>v2</p>',
      size: 9,
    })
    const body = await callTool(db, 'get_artifact', {
      id: published.id,
      include: ['versions'],
    })
    expect(body.error).toBeUndefined()
    const result = body.result as {
      isError?: boolean
      structuredContent?: {
        versions?: Array<{ version_id: string; is_current: boolean }>
        versions_has_more?: boolean
      }
    }
    expect(result.isError).toBeFalsy()
    const versions = result.structuredContent?.versions ?? []
    expect(versions).toHaveLength(2)
    expect(result.structuredContent?.versions_has_more).toBe(false)
    const current = versions.filter((v) => v.is_current)
    expect(current).toHaveLength(1)
    expect(current[0]?.version_id).toBe(updated.versionId)
    expect(current[0]).toHaveProperty('label', 'Restructured')
    expect(versions.find((v) => !v.is_current)).not.toHaveProperty('label')
  })

  test('get_artifact omits versions when include is not passed', async () => {
    const { id } = await publishOwnerDoc('# Plain\n\nbody')
    storageMock.getArtifact.mockResolvedValue({
      text: async () => '# Plain\n\nbody',
      size: 13,
    })
    const body = await callTool(db, 'get_artifact', { id })
    const result = body.result as {
      structuredContent?: Record<string, unknown>
    }
    expect(result.structuredContent).not.toHaveProperty('versions')
  })

  test('get_artifact rejects comments include', async () => {
    const { id } = await publishOwnerDoc('# Plain\n\nbody')
    const body = await callTool(db, 'get_artifact', {
      id,
      include: ['comments'],
    })
    expect(body.error).toBeUndefined()
    expect((body.result as { isError?: boolean }).isError).toBe(true)
    expect(storageMock.getArtifact).not.toHaveBeenCalled()
  })

  test('list_comments returns threads with messages and ids', async () => {
    const { sessionUser, id } = await publishOwnerDoc()
    const created = await startCommentThread(db, sessionUser, {
      artifactId: id,
      body: 'Looks good to me',
    })
    expect(created.kind).toBe('ok')

    const body = await callTool(db, 'list_comments', { id })
    expect(body.error).toBeUndefined()
    const result = body.result as {
      isError?: boolean
      structuredContent?: {
        artifact_id?: string
        comments?: Array<{
          status?: string
          anchor?: { kind?: string }
          messages?: Array<{
            message_id?: string
            body?: string
            author_email?: string
          }>
        }>
        comments_has_more?: boolean
      }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.artifact_id).toBe(id)
    const threads = result.structuredContent?.comments ?? []
    expect(threads).toHaveLength(1)
    expect(threads[0]?.status).toBe('open')
    expect(threads[0]?.anchor?.kind).toBe('artifact')
    expect(threads[0]?.messages?.[0]?.body).toBe('Looks good to me')
    expect(threads[0]?.messages?.[0]?.author_email).toBe('owner-1@example.com')
    // The message id is exposed so update_comment / delete_comment can target it.
    expect(threads[0]?.messages?.[0]?.message_id).toBeTruthy()
    expect(result.structuredContent?.comments_has_more).toBe(false)
  })

  test('list_comments reads a colleague’s shared artifact comments', async () => {
    await seedUser(db, { id: 'mate-6', workspaceId: 'ws-a' })
    const mate = await loadMcpUser(db, 'mate-6')
    if (!mate) throw new Error('seed failed')
    const mateSession = mcpUserAsSessionUser(mate)
    // A workspace-visible artifact mate published; owner-1 (the caller) can view
    // it but does not own it.
    const published = await uploadShareable(db, mate, {
      createdVia: 'web',
      file: buildArtifactFile('# Shared doc\n\nbody', 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')
    const created = await startCommentThread(db, mateSession, {
      artifactId: published.id,
      body: 'Mate left a note',
    })
    if (created.kind !== 'ok') throw new Error('seed thread failed')

    const body = await callTool(db, 'list_comments', {
      id: published.id,
    })
    expect(body.error).toBeUndefined()
    const result = body.result as {
      isError?: boolean
      structuredContent?: {
        comments?: Array<{ messages?: Array<{ body?: string }> }>
      }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.comments?.[0]?.messages?.[0]?.body).toBe(
      'Mate left a note',
    )
  })

  test('get_artifact omits versions for an artifact you do not own', async () => {
    await seedUser(db, { id: 'mate-7', workspaceId: 'ws-a' })
    const mate = await loadMcpUser(db, 'mate-7')
    if (!mate) throw new Error('seed failed')
    const published = await uploadShareable(db, mate, {
      createdVia: 'web',
      file: buildArtifactFile('# Theirs\n\nbody', 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    storageMock.getArtifact.mockResolvedValue({
      text: async () => '# Theirs\n\nbody',
      size: 13,
    })
    const body = await callTool(db, 'get_artifact', {
      id: published.id,
      include: ['versions'],
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: Record<string, unknown>
    }
    expect(result.isError).toBeFalsy()
    // Version history is authoring detail, so it isn't returned for others' work.
    expect(result.structuredContent).not.toHaveProperty('versions')
  })

  test('list_comments refuses a colleague’s private artifact not shared with you', async () => {
    await seedUser(db, { id: 'mate-8', workspaceId: 'ws-a' })
    const mate = await loadMcpUser(db, 'mate-8')
    if (!mate) throw new Error('seed failed')
    // Same workspace, but private and not granted to owner-1 — must stay hidden.
    const published = await uploadShareable(db, mate, {
      createdVia: 'web',
      file: buildArtifactFile('# Mate private', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    const body = await callTool(db, 'list_comments', {
      id: published.id,
    })
    expect(errorPayload(body).code).toBe('not-found')
  })

  test('list_comments refuses an artifact in another workspace', async () => {
    // A private artifact owned by someone in another workspace is not viewable,
    // so get_artifact yields not-found rather than leaking source or threads.
    await seedWorkspace(db, { id: 'ws-b', hd: 'other.com' })
    await seedUser(db, { id: 'other-1', workspaceId: 'ws-b' })
    const other = await loadMcpUser(db, 'other-1')
    if (!other) throw new Error('seed failed')
    const published = await uploadShareable(db, other, {
      createdVia: 'web',
      file: buildArtifactFile('# secret', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return

    const body = await callTool(db, 'list_comments', {
      id: published.id,
    })
    expect(errorPayload(body).code).toBe('not-found')
  })

  test('post_comment starts a new thread on an artifact you can view', async () => {
    const { id } = await publishOwnerDoc()

    const body = await callTool(db, 'post_comment', {
      id,
      body: 'Please tighten the intro',
    })
    expect(body.error).toBeUndefined()
    const content = postCommentContent(body)
    expect(content.reply).toBe(false)
    expect(content.thread_id).toBeTruthy()
    expect(content.thread?.status).toBe('open')
    expect(content.thread?.anchor?.kind).toBe('artifact')
    expect(content.thread?.messages?.[0]?.body).toBe('Please tighten the intro')
    expect(content.thread?.messages?.[0]?.author_email).toBe(
      'owner-1@example.com',
    )

    const listed = await callTool(db, 'list_comments', { id })
    const threads =
      (listed.result as { structuredContent?: { comments?: unknown[] } })
        .structuredContent?.comments ?? []
    expect(threads).toHaveLength(1)
  })

  test('post_comment retried with the same client mutation id returns the stored thread', async () => {
    const { id } = await publishOwnerDoc()
    const post = () =>
      callTool(db, 'post_comment', {
        id,
        body: 'Sent twice after a timeout',
        client_mutation_id: 'mcp-retry-1',
      })

    const first = postCommentContent(await post())
    const second = postCommentContent(await post())

    expect(second.thread_id).toBe(first.thread_id)
    expect(second.thread?.messages).toHaveLength(1)
    const listed = await callTool(db, 'list_comments', { id })
    expect(
      (listed.result as { structuredContent?: { comments?: unknown[] } })
        .structuredContent?.comments,
    ).toHaveLength(1)
  })

  test('post_comment returns the resolved link artifact URL', async () => {
    await db
      .updateTable('workspaces')
      .set({ plan: 'plus', link_sharing_enabled: 1 })
      .where('id', '=', 'ws-a')
      .execute()
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('# Link comments', 'markdown'),
      visibility: 'link',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')

    const body = await callTool(db, 'post_comment', {
      id: published.id,
      body: 'Comment on the link artifact',
    })

    expect(postCommentContent(body).share_url).toBe(
      `https://${published.id}.localhost:5173/`,
    )
  })

  test('MCP shares the service posting allowance and exposes retry timing', async () => {
    // The allowance is a fixed UTC minute window. Start at the top of a minute
    // so the 20 admissions cannot straddle a boundary and reset the count.
    vi.useFakeTimers({ toFake: ['Date'], shouldAdvanceTime: true })
    onTestFinished(() => {
      vi.useRealTimers()
    })
    vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'))
    const { sessionUser, id } = await publishOwnerDoc()
    const created = await startCommentThread(db, sessionUser, {
      artifactId: id,
      body: 'Browser/service admission',
    })
    if (created.kind !== 'ok') throw new Error('seed failed')
    for (let i = 0; i < 19; i++) {
      const posted = await callTool(db, 'post_comment', {
        id,
        body: 'MCP reply',
        reply_to: created.threadId,
      })
      expect((posted.result as { isError?: boolean }).isError).toBeFalsy()
    }
    const rejected = errorPayload(
      await callTool(db, 'post_comment', { id, body: 'Over the shared limit' }),
    )
    expect(rejected).toMatchObject({
      code: 'rate-limited',
      retry_after_seconds: expect.any(Number),
      retry_at: expect.any(String),
    })
    expect(
      await db
        .selectFrom('comment_post_windows')
        .select('admissions')
        .where('user_id', '=', sessionUser.id)
        .where('shareable_id', '=', id)
        .executeTakeFirstOrThrow(),
    ).toEqual({ admissions: 20 })
    const page = await callTool(db, 'list_comments', {
      id,
      thread_id: created.threadId,
    })
    const window = (
      page.result as {
        structuredContent: {
          comments: Array<{
            message_count: number
            older_cursor: string
            messages: unknown[]
          }>
        }
      }
    ).structuredContent.comments[0]
    expect(window!.message_count).toBe(20)
    expect(window!.messages).toHaveLength(4)
    const older = await callTool(db, 'list_comments', {
      id,
      thread_id: created.threadId,
      before: window!.older_cursor,
      limit: 5,
    })
    expect(
      (
        older.result as {
          structuredContent: { comments: Array<{ messages: unknown[] }> }
        }
      ).structuredContent.comments[0]!.messages,
    ).toHaveLength(6)
  })

  test('post_comment replies to an existing thread', async () => {
    const { sessionUser, id } = await publishOwnerDoc()
    const created = await startCommentThread(db, sessionUser, {
      artifactId: id,
      body: 'First note',
    })
    if (created.kind !== 'ok') throw new Error('seed thread failed')

    // Fast bounded readback can put both writes in one millisecond. Establish
    // chronology explicitly instead of depending on random IDs to break the tie.
    await db
      .updateTable('comment_messages')
      .set({ created_at: new Date(Date.now() - 1000).toISOString() })
      .where('thread_id', '=', created.threadId)
      .execute()

    const body = await callTool(db, 'post_comment', {
      id,
      body: 'Replying to the note',
      reply_to: created.threadId,
    })
    expect(body.error).toBeUndefined()
    const content = postCommentContent(body)
    expect(content.reply).toBe(true)
    expect(content.thread_id).toBe(created.threadId)
    expect(content.thread?.messages?.map((m) => m.body)).toEqual([
      'First note',
      'Replying to the note',
    ])
  })

  test('post_comment rejects a reply to an unknown thread', async () => {
    const { id } = await publishOwnerDoc()
    const body = await callTool(db, 'post_comment', {
      id,
      body: 'hi',
      reply_to: 'no-such-thread',
    })
    expect(errorPayload(body).code).toBe('thread-not-found')
  })

  test('post_comment refuses a reply to a resolved thread', async () => {
    const { sessionUser, id } = await publishOwnerDoc()
    const created = await startCommentThread(db, sessionUser, {
      artifactId: id,
      body: 'To be resolved',
    })
    if (created.kind !== 'ok') throw new Error('seed thread failed')
    const resolved = await editComment(
      db,
      sessionUser,
      { artifactId: id },
      {
        kind: 'update',
        threadId: created.threadId,
        resolved: true,
      },
    )
    expect(resolved.kind).toBe('ok')

    const body = await callTool(db, 'post_comment', {
      id,
      body: 'late reply',
      reply_to: created.threadId,
    })
    expect(errorPayload(body).code).toBe('thread-resolved')
  })

  test('post_comment refuses an artifact you cannot view', async () => {
    await seedWorkspace(db, { id: 'ws-b', hd: 'other.com' })
    await seedUser(db, { id: 'other-1', workspaceId: 'ws-b' })
    const other = await loadMcpUser(db, 'other-1')
    if (!other) throw new Error('seed failed')
    const published = await uploadShareable(db, other, {
      createdVia: 'web',
      file: buildArtifactFile('# secret', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    expect(published.kind).toBe('ok')
    if (published.kind !== 'ok') return

    const body = await callTool(db, 'post_comment', {
      id: published.id,
      body: 'sneaking a comment in',
    })
    expect(errorPayload(body).code).toBe('not-found')
  })

  test('post_comment anchors a comment to a quoted span', async () => {
    const source = '# Title\n\nThe quick brown fox jumps over the dog.'
    const { id } = await publishOwnerDoc(source)
    storageMock.getArtifact.mockResolvedValue({
      text: async () => source,
      size: source.length,
    })
    const body = await callTool(db, 'post_comment', {
      id,
      body: 'tighten this',
      quote: 'quick brown fox',
    })
    expect(body.error).toBeUndefined()
    const result = body.result as {
      isError?: boolean
      structuredContent?: {
        thread?: { anchor?: { kind?: string; quoted_text?: string } }
      }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.thread?.anchor?.kind).toBe('text')
    expect(result.structuredContent?.thread?.anchor?.quoted_text).toBe(
      'quick brown fox',
    )
    const anchors = await db
      .selectFrom('comment_anchors')
      .select('quoted_text')
      .execute()
    expect(anchors.map((a) => a.quoted_text)).toEqual(['quick brown fox'])
  })

  test.each([
    { quote: 'target', quote_before: '', quote_after: '' },
    { quote: `${' '.repeat(1000)}target`, quote_before: '', quote_after: '' },
    {
      quote: 'target',
      quote_before: 'b'.repeat(201),
      quote_after: 'a'.repeat(201),
    },
  ])(
    'post_comment accepts and normalizes legacy quote/context input: %j',
    async (input) => {
      const source = `# Doc\n\n${'b'.repeat(201)}target${'a'.repeat(201)}`
      const { id } = await publishOwnerDoc(source)
      storageMock.getArtifact.mockResolvedValue({
        text: async () => source,
        size: source.length,
      })
      const body = await callTool(db, 'post_comment', {
        id,
        body: 'here',
        ...input,
      })
      expect(body.error).toBeUndefined()
      expect(body.result?.isError).toBeFalsy()
      expect(body.result?.structuredContent).toMatchObject({
        thread: { anchor: { kind: 'text', quoted_text: 'target' } },
      })
      const anchor = await db
        .selectFrom('comment_anchors')
        .select(['prefix_text', 'suffix_text'])
        .executeTakeFirstOrThrow()
      expect(anchor.prefix_text!.length).toBeLessThanOrEqual(400)
      expect(anchor.suffix_text!.length).toBeLessThanOrEqual(400)
    },
  )

  test('list_comments serializes distinct stored context for repeated viewer quotes', async () => {
    const { id, sessionUser } = await publishOwnerDoc(
      'first word end; second word end',
    )
    const access = (await loadCommentAccess(db, sessionUser, id))!
    const expected = []
    for (const [index, before] of ['first ', 'second '].entries()) {
      const created = await startCommentThread(db, sessionUser, {
        artifactId: access.shareableId,
        body: 'Check',
        anchor: {
          selectorFormat: 'normalized-v1',
          versionId: access.currentVersionId!,
          quotedText: 'word',
          locus: { headings: ['Teams', 'Training'], block_text: 'word' },
          prefixText: before,
          suffixText: index === 0 ? ' end;' : ' end',
          textStart: index === 0 ? 6 : 23,
          textEnd: index === 0 ? 10 : 27,
          textHash: 'a'.repeat(64),
          ambiguousAtCreation: index === 1,
          cssPath: null,
        },
      })
      if (created.kind !== 'ok') throw new Error('creation failed')
      expected.push({
        kind: 'text',
        quoted_text: 'word',
        locus: { headings: ['Teams', 'Training'], block_text: 'word' },
        state: 'orphaned',
        position_state: 'unchecked',
        quote_before: before,
        quote_after: index === 0 ? ' end;' : ' end',
        version_id: access.currentVersionId,
        target_path: access.entrypointPath ?? '/index.html',
        ambiguous_at_creation: index === 1,
      })
    }
    const listed = await callTool(db, 'list_comments', { id })
    const data = listed.result?.structuredContent as {
      comments: Array<{ anchor: unknown }>
    }
    expect(data.comments.map((thread) => thread.anchor)).toEqual(
      expect.arrayContaining(expected),
    )
    expect(data.comments).toHaveLength(2)
  })

  test('PDF page comments keep their page through listing and every thread mutation', async () => {
    const { id, sessionUser } = await publishOwnerDoc()
    const { current_version_id: versionId } = await db
      .updateTable('shareables')
      .set({ artifact_kind: 'pdf' })
      .where('id', '=', id)
      .returning('current_version_id')
      .executeTakeFirstOrThrow()
    await db
      .updateTable('versions')
      .set({ artifact_kind: 'pdf', entrypoint_path: '/deck.pdf' })
      .where('id', '=', versionId!)
      .execute()
    const access = (await loadCommentAccess(db, sessionUser, id))!
    const created = await startCommentThread(db, sessionUser, {
      artifactId: access.shareableId,
      body: 'Legend is reversed',
      anchor: { kind: 'pdf-page', pageNumber: 12, versionId: versionId! },
    })
    if (created.kind !== 'ok') throw new Error('creation failed')
    const { number } = await db
      .selectFrom('versions')
      .select('number')
      .where('id', '=', versionId!)
      .executeTakeFirstOrThrow()
    const anchor = {
      kind: 'artifact',
      quoted_text: null,
      state: null,
      page_number: 12,
      version_id: versionId,
      version_number: number,
    }
    // Structured content and the JSON text carry the same thread anchor.
    const anchors = (body: { result?: Record<string, unknown> }) => {
      const result = body.result as {
        isError?: boolean
        structuredContent: {
          thread?: { anchor: unknown }
          comments?: Array<{ anchor: unknown }>
        }
        content: Array<{ type: string; text: string }>
      }
      expect(result.isError).toBeFalsy()
      const read = (content: typeof result.structuredContent) =>
        content.thread
          ? [content.thread.anchor]
          : content.comments!.map((thread) => thread.anchor)
      const structured = read(result.structuredContent)
      expect(read(JSON.parse(result.content[0]!.text))).toEqual(structured)
      return structured
    }

    expect(anchors(await callTool(db, 'list_comments', { id }))).toEqual([
      anchor,
    ])
    const replied = await callTool(db, 'post_comment', {
      id,
      body: 'Agreed',
      reply_to: created.threadId,
    })
    expect(anchors(replied)).toEqual([anchor])
    const replyId = (
      await db
        .selectFrom('comment_messages')
        .select('id')
        .where('body', '=', 'Agreed')
        .executeTakeFirstOrThrow()
    ).id
    for (const [tool, args] of [
      ['update_comment', { message_id: replyId, body: 'Agreed, fix it' }],
      ['resolve_comment', {}],
      ['reopen_comment', {}],
      ['delete_comment', { message_id: replyId }],
    ] as const)
      expect(
        anchors(
          await callTool(db, tool, { thread_id: created.threadId, ...args }),
        ),
        tool,
      ).toEqual([anchor])
    expect(
      await db.selectFrom('comment_anchors').select('page_number').execute(),
    ).toEqual([{ page_number: 12 }])
  })

  test('post_comment preserves exact context and leaves unopened versions unchecked', async () => {
    const before = Array.from({ length: 40 }, (_, i) => `before${i}`).join(' ')
    const after = Array.from({ length: 40 }, (_, i) => `after${i}`).join(' ')
    const decoy = `Unrelated introduction target${after}`
    const intended = `${before}target${after}`
    const source = `${decoy}. ${intended}`
    const { id, sessionUser } = await publishOwnerDoc(source)
    storageMock.getArtifact.mockResolvedValue({
      text: async () => source,
      size: source.length,
    })
    const posted = await callTool(db, 'post_comment', {
      id,
      body: 'Keep this occurrence selected',
      quote: 'target',
      quote_before: `  ${before}  `,
      quote_after: `  ${after}  `,
    })
    expect(posted.error).toBeUndefined()
    expect(posted.result?.isError).toBeFalsy()
    const anchor = await db
      .selectFrom('comment_anchors')
      .select(['prefix_text', 'suffix_text', 'text_start'])
      .executeTakeFirstOrThrow()
    expect(anchor.text_start).toBe(0)
    expect(postCommentContent(posted).thread?.anchor).toMatchObject({
      quote_before: ' ' + before + ' ',
      quote_after: ' ' + after + ' ',
    })
    expect(postCommentContent(posted).thread?.anchor).not.toHaveProperty(
      'ambiguous_at_creation',
    )

    // Move the intended occurrence far enough that offsets alone favor the decoy.
    const updatedSource = `${decoy}. ${'New material. '.repeat(200)}${intended}`
    const updated = await callTool(db, 'update_artifact', {
      id,
      content: updatedSource,
      format: 'markdown',
    })
    expect(updated.error).toBeUndefined()
    expect(updated.result?.isError).toBeFalsy()
    storageMock.getArtifact.mockResolvedValue({
      text: async () => updatedSource,
      size: updatedSource.length,
    })
    const access = await loadCommentAccess(db, sessionUser, id)
    if (!access) throw new Error('expected comment access')
    const threads = await loadCommentThreads(db, access, sessionUser)
    expect(threads[0]?.subject).toMatchObject({
      kind: 'text',
      state: 'orphaned',
      positionState: 'unchecked',
      quotedText: 'target',
      textStart: null,
      textEnd: null,
    })
    expect(anchor.prefix_text).toBe(' ' + before + ' ')
    expect(anchor.suffix_text).toBe(' ' + after + ' ')
  })

  test.each([' '.repeat(1001), 'x'.repeat(1001)])(
    'post_comment preserves structured recovery for an unusable long quote',
    async (quote) => {
      const { id } = await publishOwnerDoc('# Doc\n\ntext')
      const body = await callTool(db, 'post_comment', {
        id,
        body: 'here',
        quote,
      })
      expect(body.error).toBeUndefined()
      expect(errorPayload(body)).toMatchObject({
        code: 'invalid-comment',
        recoverable_by: 'agent',
        hint: expect.stringContaining('1000'),
      })
    },
  )

  test('post_comment disambiguates a repeated quote with surrounding context', async () => {
    const source = '# Doc\n\nalpha target omega and later beta target gamma.'
    const { id } = await publishOwnerDoc(source)
    storageMock.getArtifact.mockResolvedValue({
      text: async () => source,
      size: source.length,
    })
    const body = await callTool(db, 'post_comment', {
      id,
      body: 'here',
      quote: 'target',
      quote_before: 'beta ',
      quote_after: ' gamma',
    })
    expect((body.result as { isError?: boolean }).isError).toBeFalsy()
    const anchor = await db
      .selectFrom('comment_anchors')
      .select(['prefix_text', 'suffix_text'])
      .executeTakeFirstOrThrow()
    // The supplied context is stored, anchoring the second 'target', not the first.
    expect(anchor.prefix_text).toBe('beta ')
    expect(anchor.suffix_text).toBe(' gamma')
  })

  test('post_comment defers absent quote resolution to the viewer', async () => {
    const source = '# Doc\n\nNothing relevant here.'
    const { id } = await publishOwnerDoc(source)
    storageMock.getArtifact.mockResolvedValue({
      text: async () => source,
      size: source.length,
    })
    const body = await callTool(db, 'post_comment', {
      id,
      body: 'x',
      quote: 'a phrase that is not present',
    })
    expect(body.result?.structuredContent).toMatchObject({
      thread: {
        anchor: {
          kind: 'text',
          state: 'orphaned',
          position_state: 'unchecked',
        },
      },
    })
  })

  test('post_comment returns quote-unsupported for a multi-file site', async () => {
    const { id } = await publishOwnerDoc('# Doc\n\nbody')
    // Promote both the shareable and its version to a bundle kind, which has no
    // single anchorable text.
    await db
      .updateTable('shareables')
      .set({ artifact_kind: 'static_site' })
      .where('id', '=', id)
      .execute()
    await db
      .updateTable('versions')
      .set({ artifact_kind: 'static_site' })
      .where('shareable_id', '=', id)
      .execute()

    const body = await callTool(db, 'post_comment', {
      id,
      body: 'x',
      quote: 'body',
    })
    expect(errorPayload(body).code).toBe('quote-unsupported')
  })

  test('post_comment rejects a quote combined with a reply', async () => {
    const { sessionUser, id } = await publishOwnerDoc('# Doc\n\nThe text here.')
    const access = await loadCommentAccess(db, sessionUser, id)
    if (!access) throw new Error('expected comment access')
    const created = await startCommentThread(db, sessionUser, {
      artifactId: access.shareableId,
      body: 'First',
    })
    if (created.kind !== 'ok') throw new Error('seed thread failed')

    const body = await callTool(db, 'post_comment', {
      id,
      body: 'x',
      reply_to: created.threadId,
      quote: 'text'.repeat(251),
      quote_before: '',
      quote_after: 'x'.repeat(201),
    })
    expect(errorPayload(body).code).toBe('quote-on-reply')
  })

  // Seed a thread on owner-1's workspace-visible artifact, authored by `author`
  // (defaults to owner-1), and return the thread id, first message id, and the
  // artifact id the comment tools act on.
  async function seedThread(authorId = 'owner-1', body = 'Needs a look') {
    const { id } = await publishOwnerDoc()
    const author = await loadMcpUser(db, authorId)
    if (!author) throw new Error('seed failed')
    const authorSession = mcpUserAsSessionUser(author)
    const access = await loadCommentAccess(db, authorSession, id)
    if (!access) throw new Error('expected comment access')
    const created = await startCommentThread(db, authorSession, {
      artifactId: access.shareableId,
      body: body,
    })
    if (created.kind !== 'ok') throw new Error('seed thread failed')
    const message = await db
      .selectFrom('comment_messages')
      .select('id')
      .where('thread_id', '=', created.threadId)
      .executeTakeFirstOrThrow()
    return {
      artifactId: id,
      threadId: created.threadId,
      messageId: message.id,
    }
  }

  test('resolve_comment resolves and reopen_comment reopens a thread', async () => {
    const { threadId } = await seedThread()
    const resolved = await callTool(db, 'resolve_comment', {
      thread_id: threadId,
    })
    const r1 = resolved.result as {
      isError?: boolean
      structuredContent?: { thread?: { status?: string } }
    }
    expect(r1.isError).toBeFalsy()
    expect(r1.structuredContent?.thread?.status).toBe('resolved')

    const reopened = await callTool(db, 'reopen_comment', {
      thread_id: threadId,
    })
    const r2 = reopened.result as {
      structuredContent?: { thread?: { status?: string } }
    }
    expect(r2.structuredContent?.thread?.status).toBe('open')
  })

  test.each([
    ['resolve_comment', false],
    ['reopen_comment', true],
    ['reopen_comment', false],
  ] as const)(
    '%s repeats without changes (initially resolved: %s)',
    async (name, initiallyResolved) => {
      const { threadId } = await seedThread()
      if (initiallyResolved) {
        await callTool(db, 'resolve_comment', { thread_id: threadId })
      }
      vi.useFakeTimers({ toFake: ['Date'] })
      try {
        vi.setSystemTime(new Date('2026-06-01T00:00:00.000Z'))
        const first = await callTool(db, name, { thread_id: threadId })
        const before = await db
          .selectFrom('comment_threads')
          .selectAll()
          .where('id', '=', threadId)
          .executeTakeFirstOrThrow()
        vi.setSystemTime(new Date('2026-06-02T00:00:00.000Z'))
        const repeated = await callTool(db, name, { thread_id: threadId })
        expect(repeated.result).toEqual(first.result)
        expect(repeated.result).not.toHaveProperty('isError', true)
        expect(
          await db
            .selectFrom('comment_threads')
            .selectAll()
            .where('id', '=', threadId)
            .executeTakeFirstOrThrow(),
        ).toEqual(before)
      } finally {
        vi.useRealTimers()
      }
    },
  )

  test('update_comment edits your own comment body', async () => {
    const { threadId, messageId } = await seedThread()
    const body = await callTool(db, 'update_comment', {
      thread_id: threadId,
      message_id: messageId,
      body: 'Edited text',
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { thread?: { messages?: Array<{ body?: string }> } }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.thread?.messages?.[0]?.body).toBe(
      'Edited text',
    )
    const row = await db
      .selectFrom('comment_messages')
      .select('body')
      .where('id', '=', messageId)
      .executeTakeFirst()
    expect(row?.body).toBe('Edited text')
  })

  test('update_comment forbids editing another member’s comment', async () => {
    await seedUser(db, { id: 'mate-4', workspaceId: 'ws-a' })
    const { threadId, messageId } = await seedThread('mate-4', 'Mate note')
    // owner-1 (the callTool identity) is the artifact owner but not the author,
    // so editing the body is refused even though they could resolve the thread.
    const body = await callTool(db, 'update_comment', {
      thread_id: threadId,
      message_id: messageId,
      body: 'Hijacked',
    })
    expect(errorPayload(body).code).toBe('forbidden')
    const row = await db
      .selectFrom('comment_messages')
      .select('body')
      .where('id', '=', messageId)
      .executeTakeFirst()
    expect(row?.body).toBe('Mate note')
  })

  test('resolve_comment reports not-found for an unknown thread', async () => {
    const body = await callTool(db, 'resolve_comment', {
      thread_id: 'no-such-thread',
    })
    expect(errorPayload(body).code).toBe('not-found')
  })

  test('delete_comment removes a single message and keeps the thread', async () => {
    const { artifactId, threadId, messageId } = await seedThread()
    // A second message so the thread survives the first message's deletion.
    await callTool(db, 'post_comment', {
      id: artifactId,
      body: 'second message',
      reply_to: threadId,
    })
    const body = await callTool(db, 'delete_comment', {
      thread_id: threadId,
      message_id: messageId,
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: {
        thread_deleted?: boolean
        thread?: { messages?: Array<{ body?: string }> }
      }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent).toHaveProperty(
      'deleted_message_id',
      messageId,
    )
    expect(result.structuredContent?.thread_deleted).toBe(false)
    const bodies = result.structuredContent?.thread?.messages?.map(
      (m) => m.body,
    )
    expect(bodies).toEqual(['second message'])
    const rows = await db
      .selectFrom('comment_messages')
      .select('id')
      .where('id', '=', messageId)
      .execute()
    expect(rows).toEqual([])
  })

  test('delete_comment rejects a message from another thread', async () => {
    const { id } = await publishOwnerDoc()
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const sessionUser = mcpUserAsSessionUser(user)
    const access = await loadCommentAccess(db, sessionUser, id)
    if (!access) throw new Error('expected comment access')
    const first = await startCommentThread(db, sessionUser, {
      artifactId: access.shareableId,
      body: 'First',
    })
    const second = await startCommentThread(db, sessionUser, {
      artifactId: access.shareableId,
      body: 'Second',
    })
    if (first.kind !== 'ok' || second.kind !== 'ok') {
      throw new Error('seed thread failed')
    }
    const secondMessage = await db
      .selectFrom('comment_messages')
      .select('id')
      .where('thread_id', '=', second.threadId)
      .executeTakeFirstOrThrow()

    const body = await callTool(db, 'delete_comment', {
      thread_id: first.threadId,
      message_id: secondMessage.id,
    })

    expect(errorPayload(body).code).toBe('message-not-found')
    const rows = await db
      .selectFrom('comment_messages')
      .select('id')
      .where('id', '=', secondMessage.id)
      .execute()
    expect(rows).toHaveLength(1)
  })

  test('delete_comment deletes a whole thread', async () => {
    const { threadId } = await seedThread()
    const body = await callTool(db, 'delete_comment', { thread_id: threadId })
    const result = body.result as {
      isError?: boolean
      structuredContent?: { thread_deleted?: boolean }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.thread_deleted).toBe(true)
    const rows = await db
      .selectFrom('comment_threads')
      .select('id')
      .where('id', '=', threadId)
      .execute()
    expect(rows).toEqual([])
  })

  test('delete_comment deleting the only message removes the thread', async () => {
    const { threadId, messageId } = await seedThread()
    const body = await callTool(db, 'delete_comment', {
      thread_id: threadId,
      message_id: messageId,
    })
    const result = body.result as {
      structuredContent?: { thread_deleted?: boolean }
    }
    expect(result.structuredContent).toHaveProperty(
      'deleted_message_id',
      messageId,
    )
    expect(result.structuredContent?.thread_deleted).toBe(true)
    const rows = await db
      .selectFrom('comment_threads')
      .select('id')
      .where('id', '=', threadId)
      .execute()
    expect(rows).toEqual([])
  })

  test('delete_comment forbids a viewer from deleting another’s thread', async () => {
    await seedUser(db, { id: 'mate-5', workspaceId: 'ws-a' })
    const mate = await loadMcpUser(db, 'mate-5')
    if (!mate) throw new Error('seed failed')
    const mateSession = mcpUserAsSessionUser(mate)
    const published = await uploadShareable(db, mate, {
      createdVia: 'web',
      file: buildArtifactFile('# Mate doc', 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')
    const created = await startCommentThread(db, mateSession, {
      artifactId: published.id,
      body: 'Mate only',
    })
    if (created.kind !== 'ok') throw new Error('seed thread failed')

    // owner-1 can view the workspace artifact but is neither the author, the
    // artifact owner, nor an admin, so the delete is refused.
    const body = await callTool(db, 'delete_comment', {
      thread_id: created.threadId,
    })
    expect(errorPayload(body).code).toBe('forbidden')
    const rows = await db
      .selectFrom('comment_threads')
      .select('id')
      .where('id', '=', created.threadId)
      .execute()
    expect(rows).toHaveLength(1)
  })

  test('delete_comment reports not-found for an unknown thread', async () => {
    const body = await callTool(db, 'delete_comment', {
      thread_id: 'no-such-thread',
    })
    expect(errorPayload(body).code).toBe('not-found')
  })

  test('list_projects returns the workspace projects with their sharing scope', async () => {
    await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Marketing',
      description: 'Campaign drafts',
      baseVisibility: 'workspace',
    })
    await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Board deck',
      description: null,
      baseVisibility: 'private',
    })

    const body = await callTool(db, 'list_projects')
    expect(body.error).toBeUndefined()
    const byName = new Map(listProjects(body).map((p) => [p.name, p]))
    expect(byName.get('Marketing')?.base_visibility).toBe('workspace')
    // owner-1 has no locale, so the label falls back to the default (English).
    expect(byName.get('Marketing')?.base_visibility_label).toBe(
      'Everyone in this workspace',
    )
    expect(byName.get('Marketing')?.description).toBe('Campaign drafts')
    expect(byName.get('Marketing')?.file_count).toBe(0)
    expect(byName.get('Board deck')?.base_visibility).toBe('private')
    expect(byName.get('Board deck')?.base_visibility_label).toBe(
      'Project members only',
    )
    expect(byName.get('Board deck')?.description).toBeNull()
  })

  test('list_projects excludes private destinations without placement authority and retains an authorized control', async () => {
    await seedUser(db, { id: 'other-poster', workspaceId: 'ws-a' })
    await createTestProject(db, 'ws-a', 'other-poster', {
      name: 'Unavailable destination',
      description: null,
      baseVisibility: 'private',
    })
    await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Available destination',
      description: null,
      baseVisibility: 'private',
    })
    expect(
      listProjects(await callTool(db, 'list_projects')).map((p) => p.name),
    ).toEqual(['Available destination'])
  })

  test('list_projects omits archived projects', async () => {
    await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Active',
      description: null,
      baseVisibility: 'workspace',
    })
    const archivedId = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Archived',
      description: null,
      baseVisibility: 'workspace',
    })
    await db
      .updateTable('artifact_containers')
      .set({ archived_at: NOW })
      .where('id', '=', archivedId)
      .execute()

    const names = listProjects(await callTool(db, 'list_projects')).map(
      (p) => p.name,
    )
    expect(names).toEqual(['Active'])
  })

  test('list_projects does not list another workspace projects', async () => {
    await seedWorkspace(db, { id: 'ws-b', hd: 'other.com' })
    await seedUser(db, { id: 'other-1', workspaceId: 'ws-b' })
    await createTestProject(db, 'ws-b', 'other-1', {
      name: 'Their project',
      description: null,
      baseVisibility: 'workspace',
    })

    expect(listProjects(await callTool(db, 'list_projects'))).toEqual([])
  })

  test('list_projects returns an empty list when there are no projects', async () => {
    const body = await callTool(db, 'list_projects')
    expect(body.error).toBeUndefined()
    expect(listProjects(body)).toEqual([])
  })

  test('create_project creates a project and returns its id and scope', async () => {
    const body = await callTool(db, 'create_project', {
      name: 'Launch',
      description: 'Q3 launch artifacts',
    })
    const result = body.result as {
      isError?: boolean
      structuredContent?: ProjectEntry
    }
    expect(result.isError).toBeFalsy()
    const project = result.structuredContent ?? {}
    expect(project.name).toBe('Launch')
    expect(project.description).toBe('Q3 launch artifacts')
    // Defaults to workspace scope when base_visibility is omitted.
    expect(project.base_visibility).toBe('workspace')
    expect(project.base_visibility_label).toBe('Everyone in this workspace')
    expect(project.file_count).toBe(0)
    // The new project shows up in list_projects and accepts an artifact.
    const listed = listProjects(await callTool(db, 'list_projects')).map(
      (p) => p.id,
    )
    expect(listed).toContain(project.id)
  })

  test('create_project honors a private base_visibility', async () => {
    const body = await callTool(db, 'create_project', {
      name: 'Board deck',
      base_visibility: 'private',
    })
    const project =
      (body.result as { structuredContent?: ProjectEntry }).structuredContent ??
      {}
    expect(project.base_visibility).toBe('private')
    expect(project.description).toBeNull()
  })

  test('a full project limit is explained without an upgrade offer', async () => {
    for (const name of ['One', 'Two', 'Three', 'Four', 'Five'])
      expect(
        (await callTool(db, 'create_project', { name })).result?.isError,
      ).toBeFalsy()
    const [first] = listProjects(await callTool(db, 'list_projects'))
    await callTool(db, 'edit_project', { id: first?.id, archived: true })
    await callTool(db, 'create_project', { name: 'Six' })

    const refusal = {
      code: 'project-limit-reached',
      message: 'This workspace has reached its limit of 5 projects.',
      recoverable_by: 'human',
      hint: 'Ask the user which project to archive, then try again.',
    }
    expect(
      errorPayload(await callTool(db, 'create_project', { name: 'Seven' })),
    ).toEqual(refusal)
    expect(
      errorPayload(
        await callTool(db, 'edit_project', { id: first?.id, archived: false }),
      ),
    ).toEqual(refusal)
  })

  test('full storage is explained without an upgrade offer', async () => {
    await db
      .updateTable('workspaces')
      .set({ storage_used_bytes: 104857600 })
      .where('id', '=', 'ws-a')
      .execute()

    const body = await callTool(db, 'share_artifact', { content: '# Report' })

    expect(errorPayload(body)).toEqual({
      code: 'quota-exceeded',
      message: 'The workspace is out of storage.',
      recoverable_by: 'human',
      hint: 'Tell the user that storage is full. Deleting files that are no longer needed frees space.',
    })
  })

  test('create_project rejects users with self-upload disabled', async () => {
    await db
      .updateTable('workspaces')
      .set({ self_upload_enabled: 0 })
      .where('id', '=', 'ws-a')
      .execute()

    const body = await callTool(db, 'create_project', { name: 'Blocked' })

    expect(errorPayload(body).code).toBe('self-upload-disabled')
    const projects = await db
      .selectFrom('artifact_containers')
      .select('id')
      .where('kind', '=', 'project')
      .execute()
    expect(projects).toEqual([])
  })

  test('create_project files a freshly published artifact under the new project', async () => {
    const project =
      (
        (await callTool(db, 'create_project', { name: 'Filing' })).result as {
          structuredContent?: ProjectEntry
        }
      ).structuredContent ?? {}
    const { id } = await publishOwnerDoc('# To be filed\n\nbody')
    const moved = await callTool(db, 'edit_artifact', {
      id,
      project_id: project.id,
    })
    expect((moved.result as { isError?: boolean }).isError).toBeFalsy()
    const row = await db
      .selectFrom('shareables')
      .select('container_id')
      .where('id', '=', id)
      .executeTakeFirst()
    expect(row?.container_id).toBe(project.id)
  })

  test('create_project rejects a blank name', async () => {
    const body = await callTool(db, 'create_project', { name: '   ' })
    expect(errorPayload(body).code).toBe('invalid-name')
  })

  test('create_project rejects an active name case-insensitively', async () => {
    await callTool(db, 'create_project', { name: 'Launch' })
    const body = await callTool(db, 'create_project', { name: 'LAUNCH' })
    expect(errorPayload(body).code).toBe('project-name-conflict')
  })

  type EditProjectContent = ProjectEntry & {
    workspace_default_role?: string
    archived?: boolean
    audience?: string[]
  }

  function editProjectContent(body: {
    result?: Record<string, unknown>
  }): EditProjectContent {
    const result = body.result as {
      isError?: boolean
      structuredContent?: EditProjectContent
    }
    expect(result.isError).toBeFalsy()
    return result.structuredContent ?? {}
  }

  test('edit_project renames, re-describes, and rescopes in one call', async () => {
    const id = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Old name',
      description: 'old',
      baseVisibility: 'workspace',
    })
    const project = editProjectContent(
      await callTool(db, 'edit_project', {
        id,
        name: 'New name',
        description: 'new description',
        base_visibility: 'private',
      }),
    )
    expect(project.name).toBe('New name')
    expect(project.description).toBe('new description')
    expect(project.base_visibility).toBe('private')
    expect(project.base_visibility_label).toBe('Project members only')
    expect(project.archived).toBe(false)
    const row = await db
      .selectFrom('artifact_containers')
      .select(['name', 'description', 'base_visibility'])
      .where('id', '=', id)
      .executeTakeFirst()
    expect(row).toMatchObject({
      name: 'New name',
      description: 'new description',
      base_visibility: 'private',
    })
  })

  test('edit_project lets members of a workspace project only view, and lets them post again', async () => {
    const id = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Read only',
      description: null,
      baseVisibility: 'workspace',
    })
    expect(
      editProjectContent(
        await callTool(db, 'edit_project', { id, name: 'Read only' }),
      ),
    ).toMatchObject({ workspace_default_role: 'contributor' })
    expect(
      editProjectContent(
        await callTool(db, 'edit_project', {
          id,
          workspace_default_role: 'viewer',
        }),
      ),
    ).toMatchObject({
      base_visibility: 'workspace',
      workspace_default_role: 'viewer',
    })
    await expect(
      db
        .selectFrom('artifact_containers')
        .select('workspace_default_role')
        .where('id', '=', id)
        .executeTakeFirst(),
    ).resolves.toEqual({ workspace_default_role: 'viewer' })
    expect(
      editProjectContent(
        await callTool(db, 'edit_project', {
          id,
          workspace_default_role: 'contributor',
        }),
      ).workspace_default_role,
    ).toBe('contributor')
  })

  test('edit_project leaves omitted fields unchanged', async () => {
    const id = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Keep',
      description: 'keep me',
      baseVisibility: 'private',
    })
    const project = editProjectContent(
      await callTool(db, 'edit_project', { id, name: 'Renamed only' }),
    )
    expect(project.name).toBe('Renamed only')
    // description and scope are untouched because they were omitted.
    expect(project.description).toBe('keep me')
    expect(project.base_visibility).toBe('private')
  })

  test('edit_project reports validation failures with edit input wording', async () => {
    const id = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Input wording',
      description: null,
      baseVisibility: 'workspace',
    })

    const body = await callTool(db, 'edit_project', { id, name: '   ' })
    expect(errorPayload(body)).toMatchObject({
      code: 'invalid-name',
      message: 'Project name or audience input is invalid.',
    })
  })

  test('edit_project rejects another active project name', async () => {
    await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Existing',
      description: null,
      baseVisibility: 'workspace',
    })
    const id = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Rename me',
      description: null,
      baseVisibility: 'workspace',
    })

    const body = await callTool(db, 'edit_project', {
      id,
      name: 'EXISTING',
    })
    expect(errorPayload(body).code).toBe('project-name-conflict')
  })

  test('edit_project adds and removes audience members', async () => {
    const id = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Audience',
      description: null,
      baseVisibility: 'private',
    })
    const added = editProjectContent(
      await callTool(db, 'edit_project', {
        id,
        add_emails: ['a@example.com', 'b@example.com'],
      }),
    )
    expect(added.audience).toEqual(['a@example.com', 'b@example.com'])
    const removed = editProjectContent(
      await callTool(db, 'edit_project', {
        id,
        remove_emails: ['a@example.com'],
      }),
    )
    expect(removed.audience).toEqual(['b@example.com'])
  })

  test('edit_project adds workspace people as contributors and outside people as viewers, like the members dialog', async () => {
    const id = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Roles',
      description: null,
      baseVisibility: 'private',
    })
    editProjectContent(
      await callTool(db, 'edit_project', {
        id,
        add_emails: ['teammate@example.com', 'guest@outside.test'],
      }),
    )
    await expect(
      db
        .selectFrom('project_share_defaults')
        .select(['email', 'role'])
        .where('project_container_id', '=', id)
        .orderBy('email')
        .execute(),
    ).resolves.toEqual([
      { email: 'guest@outside.test', role: 'viewer' },
      { email: 'teammate@example.com', role: 'contributor' },
    ])
  })

  test('edit_project archives a project and hides it from the active list', async () => {
    const id = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'To archive',
      description: null,
      baseVisibility: 'workspace',
    })
    const project = editProjectContent(
      await callTool(db, 'edit_project', { id, archived: true }),
    )
    expect(project.archived).toBe(true)
    const names = listProjects(await callTool(db, 'list_projects')).map(
      (p) => p.name,
    )
    expect(names).not.toContain('To archive')
    const row = await db
      .selectFrom('artifact_containers')
      .select('archived_at')
      .where('id', '=', id)
      .executeTakeFirst()
    expect(row?.archived_at).not.toBeNull()
  })

  async function seedProjectWithCallerRole(
    role: 'viewer' | 'contributor' | 'manager',
  ): Promise<string> {
    await seedUser(db, { id: 'creator-2', workspaceId: 'ws-a' })
    const id = await createTestProject(db, 'ws-a', 'creator-2', {
      name: `Created by someone else (${role})`,
      description: null,
      baseVisibility: 'private',
    })
    await db
      .insertInto('project_share_defaults')
      .values({
        id: `default-${id}`,
        project_container_id: id,
        email: 'owner-1@example.com',
        role,
        display_name: null,
        created_by_id: 'creator-2',
        created_at: NOW,
        updated_at: NOW,
      })
      .execute()
    return id
  }

  test('edit_project lets a project manager edit, archive and restore a project they did not create', async () => {
    const id = await seedProjectWithCallerRole('manager')

    expect(
      editProjectContent(
        await callTool(db, 'edit_project', {
          id,
          name: 'Renamed by a manager',
          add_emails: ['guest@example.com'],
        }),
      ),
    ).toMatchObject({
      name: 'Renamed by a manager',
      audience: ['guest@example.com', 'owner-1@example.com'],
    })
    expect(
      editProjectContent(
        await callTool(db, 'edit_project', { id, archived: true }),
      ).archived,
    ).toBe(true)
    expect(
      editProjectContent(
        await callTool(db, 'edit_project', { id, archived: false }),
      ).archived,
    ).toBe(false)
  })

  test.each(['contributor', 'viewer'] as const)(
    'edit_project refuses a %s',
    async (role) => {
      const id = await seedProjectWithCallerRole(role)

      for (const args of [{ name: 'Renamed' }, { archived: true }]) {
        expect(
          errorPayload(await callTool(db, 'edit_project', { id, ...args })),
        ).toMatchObject({ code: 'forbidden' })
      }
      await expect(
        db
          .selectFrom('artifact_containers')
          .select(['name', 'archived_at'])
          .where('id', '=', id)
          .executeTakeFirst(),
      ).resolves.toEqual({
        name: `Created by someone else (${role})`,
        archived_at: null,
      })
    },
  )

  async function joinWorkspaceA(userId: string) {
    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-a',
        user_id: userId,
        role: 'member',
        status: 'active',
        created_at: NOW,
        updated_at: NOW,
      })
      .execute()
  }

  async function postIntoProject(projectId: string, posterId: string) {
    const poster = await loadMcpUser(db, posterId)
    if (!poster) throw new Error('seed failed')
    const posted = await uploadShareable(db, poster, {
      createdVia: 'web',
      file: buildArtifactFile('# Posted', 'markdown'),
      visibility: 'project',
      grantEmails: [],
      containerId: projectId,
    })
    if (posted.kind !== 'ok') throw new Error(`post failed: ${posted.kind}`)
    return posted.id
  }

  function fileState(id: string) {
    return db
      .selectFrom('shareables')
      .select(['title_override', 'current_version_id', 'container_id'])
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
  }

  async function replaceRenameAndMove(id: string, destination: string) {
    return [
      await callTool(db, 'update_artifact', { id, content: '# Replaced' }),
      await callTool(db, 'edit_artifact', { id, title: 'Renamed' }),
      await callTool(db, 'edit_artifact', { id, project_id: destination }),
    ]
  }

  test.each([
    ['viewer', false, false],
    ['contributor', true, false],
    ['manager', true, true],
  ] as const)(
    "a %s in a private project may replace and rename another poster's file: %s, and move it where others can view it: %s",
    async (role, writes, moves) => {
      await joinWorkspaceA('owner-1')
      const projectId = await seedProjectWithCallerRole(role)
      const destination = await createTestProject(db, 'ws-a', 'creator-2', {
        name: 'Open to the company',
        description: null,
        baseVisibility: 'workspace',
      })
      const id = await postIntoProject(projectId, 'creator-2')
      const before = await fileState(id)

      const [replaced, renamed, moved] = await replaceRenameAndMove(
        id,
        destination,
      )
      for (const body of [replaced!, renamed!]) {
        if (writes) expect(body.result?.isError).toBeFalsy()
        else expect(errorPayload(body).code).toBe('not-found')
      }
      if (moves) expect(moved!.result?.isError).toBeFalsy()
      else
        expect(errorPayload(moved!).code).toBe(
          writes ? 'forbidden' : 'not-found',
        )

      const after = await fileState(id)
      if (!writes) {
        expect(after).toEqual(before)
        return
      }
      expect(after).toMatchObject({
        title_override: 'Renamed',
        container_id: moves ? destination : projectId,
      })
      expect(after.current_version_id).not.toBe(before.current_version_id)
    },
  )

  test('a view-only member of a company-wide project still edits other posters’ files there', async () => {
    await joinWorkspaceA('owner-1')
    await seedUser(db, { id: 'creator-2', workspaceId: 'ws-a' })
    const projectId = await createTestProject(db, 'ws-a', 'creator-2', {
      name: 'Company project',
      description: null,
      baseVisibility: 'workspace',
    })
    await db
      .insertInto('project_share_defaults')
      .values({
        id: 'default-company-viewer',
        project_container_id: projectId,
        email: 'owner-1@example.com',
        role: 'viewer',
        display_name: null,
        created_by_id: 'creator-2',
        created_at: NOW,
        updated_at: NOW,
      })
      .execute()
    const destination = await createTestProject(db, 'ws-a', 'creator-2', {
      name: 'Another company project',
      description: null,
      baseVisibility: 'workspace',
    })
    const id = await postIntoProject(projectId, 'creator-2')

    for (const body of await replaceRenameAndMove(id, destination))
      expect(body.result?.isError).toBeFalsy()
    await expect(fileState(id)).resolves.toMatchObject({
      title_override: 'Renamed',
      container_id: destination,
    })
  })

  test('a view-only member still replaces and renames a file they posted themselves', async () => {
    await joinWorkspaceA('owner-1')
    const projectId = await seedProjectWithCallerRole('contributor')
    const id = await postIntoProject(projectId, 'owner-1')
    await db
      .updateTable('project_share_defaults')
      .set({ role: 'viewer' })
      .where('project_container_id', '=', projectId)
      .execute()
    const before = await fileState(id)

    expect(
      (await callTool(db, 'update_artifact', { id, content: '# Mine' })).result
        ?.isError,
    ).toBeFalsy()
    expect(
      (await callTool(db, 'edit_artifact', { id, title: 'Still mine' })).result
        ?.isError,
    ).toBeFalsy()
    const after = await fileState(id)
    expect(after.title_override).toBe('Still mine')
    expect(after.current_version_id).not.toBe(before.current_version_id)
  })

  test('a member removed from a workspace no longer opens its files through the project audience or a grant', async () => {
    await seedWorkspace(db, { id: 'ws-b', hd: 'b.example' })
    await seedUser(db, { id: 'host-b', workspaceId: 'ws-b' })
    const projectId = await createTestProject(db, 'ws-b', 'host-b', {
      name: 'Private in B',
      description: null,
      baseVisibility: 'private',
    })
    await db
      .insertInto('project_share_defaults')
      .values({
        id: 'default-removed-member',
        project_container_id: projectId,
        email: 'owner-1@example.com',
        role: 'viewer',
        display_name: null,
        created_by_id: 'host-b',
        created_at: NOW,
        updated_at: NOW,
      })
      .execute()
    const host = await loadMcpUser(db, 'host-b')
    if (!host) throw new Error('seed failed')
    const projectFile = await postIntoProject(projectId, 'host-b')
    const granted = await uploadShareable(db, host, {
      createdVia: 'web',
      file: buildArtifactFile('# Granted', 'markdown'),
      visibility: 'private',
      grantEmails: [],
      containerId: null,
    })
    if (granted.kind !== 'ok') throw new Error('setup failed')
    await db
      .insertInto('shareable_grants')
      .values({
        shareable_id: granted.id,
        granted_email: 'owner-1@example.com',
        granted_by: 'host-b',
        granted_at: NOW,
      })
      .execute()
    storageMock.getArtifact.mockImplementation(async () => ({
      text: async () => '# Shared',
      size: 8,
    }))
    const opens = async () =>
      Promise.all(
        [projectFile, granted.id].map(async (id) => {
          const body = await callTool(db, 'get_artifact', { id })
          return body.result?.isError ? errorPayload(body).code : 'open'
        }),
      )
    await expect(opens()).resolves.toEqual(['open', 'open'])

    await db
      .insertInto('workspace_members')
      .values({
        workspace_id: 'ws-b',
        user_id: 'owner-1',
        role: 'member',
        status: 'removed',
        created_at: NOW,
        updated_at: NOW,
      })
      .execute()

    await expect(opens()).resolves.toEqual(['not-found', 'not-found'])
  })

  test('edit_project unarchives and edits a project in one call', async () => {
    const id = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Dormant',
      description: null,
      baseVisibility: 'workspace',
    })
    await db
      .updateTable('artifact_containers')
      .set({ archived_at: NOW })
      .where('id', '=', id)
      .execute()

    const project = editProjectContent(
      await callTool(db, 'edit_project', {
        id,
        archived: false,
        name: 'Revived',
      }),
    )
    expect(project.archived).toBe(false)
    expect(project.name).toBe('Revived')
    const names = listProjects(await callTool(db, 'list_projects')).map(
      (p) => p.name,
    )
    expect(names).toContain('Revived')
  })

  test('edit_project can replace a reused archived name while restoring', async () => {
    const id = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Reusable',
      description: null,
      baseVisibility: 'workspace',
    })
    await db
      .updateTable('artifact_containers')
      .set({ archived_at: NOW })
      .where('id', '=', id)
      .execute()
    await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Reusable',
      description: null,
      baseVisibility: 'workspace',
    })

    const project = editProjectContent(
      await callTool(db, 'edit_project', {
        id,
        archived: false,
        name: 'Replacement',
      }),
    )
    expect(project).toMatchObject({
      id,
      name: 'Replacement',
      archived: false,
    })
  })

  test('edit_project leaves an archived project unchanged on rename conflict', async () => {
    const id = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Sleeping',
      description: null,
      baseVisibility: 'workspace',
    })
    await db
      .updateTable('artifact_containers')
      .set({ archived_at: NOW })
      .where('id', '=', id)
      .execute()
    await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Active',
      description: null,
      baseVisibility: 'workspace',
    })

    const body = await callTool(db, 'edit_project', {
      id,
      archived: false,
      name: 'ACTIVE',
    })
    expect(errorPayload(body).code).toBe('project-name-conflict')
    const row = await db
      .selectFrom('artifact_containers')
      .select(['name', 'archived_at'])
      .where('id', '=', id)
      .executeTakeFirst()
    expect(row).toMatchObject({ name: 'Sleeping', archived_at: NOW })
  })

  test('edit_project refuses to edit an archived project without unarchiving', async () => {
    const id = await createTestProject(db, 'ws-a', 'owner-1', {
      name: 'Sleeping',
      description: null,
      baseVisibility: 'workspace',
    })
    await db
      .updateTable('artifact_containers')
      .set({ archived_at: NOW })
      .where('id', '=', id)
      .execute()

    const body = await callTool(db, 'edit_project', { id, name: 'Nope' })
    expect(errorPayload(body).code).toBe('project-archived')
    const row = await db
      .selectFrom('artifact_containers')
      .select('name')
      .where('id', '=', id)
      .executeTakeFirst()
    expect(row?.name).toBe('Sleeping')
  })

  test('edit_project forbids a non-creator non-admin from editing', async () => {
    await seedUser(db, { id: 'mate-3', workspaceId: 'ws-a' })
    const id = await createTestProject(db, 'ws-a', 'mate-3', {
      name: 'Theirs',
      description: null,
      baseVisibility: 'workspace',
    })
    // owner-1 (the callTool identity) is neither the creator nor an admin.
    const body = await callTool(db, 'edit_project', { id, name: 'Hijack' })
    expect(errorPayload(body).code).toBe('forbidden')
    const row = await db
      .selectFrom('artifact_containers')
      .select('name')
      .where('id', '=', id)
      .executeTakeFirst()
    expect(row?.name).toBe('Theirs')
  })

  test('edit_project reports not-found for an unknown project id', async () => {
    const body = await callTool(db, 'edit_project', {
      id: 'no-such-project',
      name: 'x',
    })
    expect(errorPayload(body).code).toBe('not-found')
  })

  const denyLimiter: RateLimiter = { limit: async () => ({ success: false }) }

  function errorPayload(body: { result?: Record<string, unknown> }): {
    code?: string
    message?: string
    recoverable_by?: string
  } {
    const result = body.result as {
      isError?: boolean
      content?: Array<{ text: string }>
    }
    expect(result.isError).toBe(true)
    const parsed = JSON.parse(result.content?.[0]?.text ?? '{}') as {
      error?: { code?: string; message?: string; recoverable_by?: string }
    }
    return parsed.error ?? {}
  }

  // Publish a single workspace-visible doc owned by owner-1 (the callTool
  // identity), returning what the comment tests need to act on it.
  async function publishOwnerDoc(source = '# Doc\n\nbody') {
    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    const published = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile(source, 'markdown'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    if (published.kind !== 'ok') throw new Error('publish failed')
    return { user, sessionUser: mcpUserAsSessionUser(user), id: published.id }
  }

  type PostCommentContent = {
    share_url?: string
    thread_id?: string
    reply?: boolean
    thread?: {
      status?: string
      anchor?: { kind?: string }
      messages?: Array<{ body?: string; author_email?: string }>
    }
  }

  function postCommentContent(body: {
    result?: Record<string, unknown>
  }): PostCommentContent {
    const result = body.result as {
      isError?: boolean
      structuredContent?: PostCommentContent
    }
    expect(result.isError).toBeFalsy()
    return result.structuredContent ?? {}
  }

  type ProjectEntry = {
    id?: string
    name?: string
    description?: string | null
    base_visibility?: string
    base_visibility_label?: string
    file_count?: number
  }

  function listProjects(body: {
    result?: Record<string, unknown>
  }): ProjectEntry[] {
    const result = body.result as {
      isError?: boolean
      structuredContent?: { projects?: ProjectEntry[] }
    }
    expect(result.isError).toBeFalsy()
    return result.structuredContent?.projects ?? []
  }

  test('a per-user rate limit blocks the call with an agent-recoverable error', async () => {
    const body = await callTool(
      db,
      'whoami',
      {},
      {
        perUser: denyLimiter,
        perWorkspace: null,
      },
    )
    expect(body.error).toBeUndefined()
    const error = errorPayload(body)
    expect(error.code).toBe('rate-limited')
    expect(error.recoverable_by).toBe('agent')
  })

  test('a per-workspace rate limit blocks publish before any artifact is created', async () => {
    const body = await callTool(
      db,
      'share_artifact',
      { content: '# blocked', visibility: 'private' },
      { perUser: null, perWorkspace: denyLimiter },
    )
    expect(errorPayload(body).code).toBe('rate-limited')

    const user = await loadMcpUser(db, 'owner-1')
    if (!user) throw new Error('seed failed')
    expect(await listOwnedShareables(db, user)).toHaveLength(0)
  })

  test('a limiter error fails open so a real call still succeeds', async () => {
    const throwing: RateLimiter = {
      limit: async () => {
        throw new Error('limiter down')
      },
    }
    const body = await callTool(
      db,
      'whoami',
      {},
      {
        perUser: throwing,
        perWorkspace: throwing,
      },
    )
    expect(body.error).toBeUndefined()
    const result = body.result as {
      isError?: boolean
      structuredContent?: { connected?: boolean }
    }
    expect(result.isError).toBeFalsy()
    expect(result.structuredContent?.connected).toBe(true)
  })

  test('a personal account cannot publish to the whole company', async () => {
    await seedWorkspace(db, { id: 'ws-personal', hd: null })
    await seedUser(db, { id: 'solo-1', workspaceId: 'ws-personal' })
    const user = await loadMcpUser(db, 'solo-1')
    if (!user) throw new Error('seed failed')

    expect(defaultVisibilityFor(isOrgWorkspace(user))).toBe('private')
    const result = await uploadShareable(db, user, {
      createdVia: 'web',
      file: buildArtifactFile('<p>x</p>', 'html'),
      visibility: 'workspace',
      grantEmails: [],
      containerId: null,
    })
    expect(result.kind).toBe('workspace-unavailable')
  })
})

test.each(['a', 'l'])(
  'resource execution URI uses the runtime environment for %s hosts',
  (kind) => {
    const original = env.APP_ENV
    try {
      env.APP_ENV = 'production'
      expect(
        artifactIdFromResourceUri(
          new URL(
            `https://${kind}-abc123def4--v-7631.artifactshareusercontent.com/`,
          ),
        ),
      ).toBe('abc123def4')
      expect(
        artifactIdFromResourceUri(
          new URL(
            `https://${kind}-abc123def4--v-7631.usercontent.localhost:5174/`,
          ),
        ),
      ).toBeNull()
      expect(
        artifactIdFromResourceUri(
          new URL(
            `https://${kind}-abc123def4--v-7631.artifactshareusercontent.com:5174/`,
          ),
        ),
      ).toBeNull()
      for (const uri of [
        `https://${kind}-abc123def4--v-7631.usercontent.localhost:5174/a/abc123def4`,
        `https://${kind}-abc123def4--v-7.artifactshareusercontent.com/a/abc123def4`,
        `http://${kind}-abc123def4--v-7631.artifactshareusercontent.com/a/abc123def4`,
      ])
        expect(artifactIdFromResourceUri(new URL(uri))).toBeNull()
      env.APP_ENV = 'development'
      expect(
        artifactIdFromResourceUri(
          new URL(
            `https://${kind}-abc123def4--v-7631.usercontent.localhost:5174/`,
          ),
        ),
      ).toBe('abc123def4')
      expect(
        artifactIdFromResourceUri(
          new URL(`https://${kind}-abc123def4--v-7631.usercontent.localhost/`),
        ),
      ).toBeNull()
    } finally {
      env.APP_ENV = original
    }
  },
)
