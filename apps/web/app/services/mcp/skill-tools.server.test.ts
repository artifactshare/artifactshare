import type { DatabaseSync } from 'node:sqlite'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { publishSkillFolder, seedSkillWorkspaces } from '~/test/skill-fixtures'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const state = vi.hoisted(() => ({
  devFlags: 'skills',
  bucket: null as R2Bucket | null,
}))
vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  return {
    env: {
      APP_ENV: 'development',
      DB: createD1MockFromSqliteRef(sqliteRef),
      get DEV_FLAGS() {
        return state.devFlags
      },
      get BUCKET() {
        return state.bucket
      },
    },
  }
})
import { mcpSkillsEnabled } from './identity.server'
import { createMcpServer } from './server.server'

const owner = sessionUser({ hd: 'example.com', selfUploadEnabled: true })
let db: Kysely<DB>

beforeEach(() => {
  const created = createMigratedInMemoryDb()
  sqliteRef.current = created.sqlite
  db = created.db
  state.devFlags = 'skills'
  state.bucket = r2OnMemory()
  seedSkillWorkspaces(created.sqlite)
})

afterEach(() => {
  sqliteRef.current?.close()
  sqliteRef.current = null
})

async function callMcp(
  userId: string,
  method: string,
  params: Record<string, unknown> = {},
) {
  const server = createMcpServer({
    identity: { userId, clientId: null, scopes: [], mode: 'dev' },
    skillsEnabled: await mcpSkillsEnabled(db, userId),
    db,
    executionContext: { waitUntil: vi.fn() } as unknown as ExecutionContext,
    baseUrl: 'https://artifactshare.test',
    rateLimiters: { perUser: null, perWorkspace: null },
  })
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  })
  await server.connect(transport)
  const response = await transport.handleRequest(
    new Request('https://artifactshare.test/mcp', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        accept: 'application/json, text/event-stream',
      },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, params }),
    }),
  )
  return (await response.json()) as {
    result?: Record<string, unknown>
    error?: unknown
  }
}

async function callTool(
  userId: string,
  name: string,
  args: Record<string, unknown> = {},
) {
  const { result } = await callMcp(userId, 'tools/call', {
    name,
    arguments: args,
  })
  return result as {
    content: Array<{ type: string; text: string }>
    structuredContent?: Record<string, unknown>
    isError?: boolean
  }
}

function setProjectDefault(skillId: string) {
  sqliteRef
    .current!.prepare(
      `INSERT INTO project_default_skills (project_container_id, skill_shareable_id, set_by_id, set_at)
     VALUES ('p1', ?, 'u1', '2026-01-01T00:00:00.000Z')`,
    )
    .run(skillId)
}

test("list_projects carries each project's default skill only while skills are on", async () => {
  const skill = await publishSkillFolder(owner)
  setProjectDefault(skill.id)

  const on = await callTool('u1', 'list_projects')
  state.devFlags = ''
  const off = await callTool('u1', 'list_projects')

  expect(on.structuredContent?.projects).toEqual([
    expect.objectContaining({
      id: 'p1',
      default_skill: { id: skill.id, name: 'weekly-report' },
    }),
  ])
  expect(off.structuredContent).toEqual({
    projects: [expect.not.objectContaining({ default_skill: null })],
  })
  expect(JSON.stringify(off.structuredContent)).not.toContain('default_skill')
})
