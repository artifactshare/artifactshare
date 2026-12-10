import type { DatabaseSync } from 'node:sqlite'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { SkillGetResponseSchema } from '@artifactshare/contract'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import {
  SKILL_FOLDER,
  publishSkillFolder,
  seedSkillWorkspaces,
} from '~/test/skill-fixtures'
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

function rows(query: string) {
  return sqliteRef.current!.prepare(query).all()
}

async function linkSkill() {
  const skill = await publishSkillFolder(owner)
  sqliteRef
    .current!.prepare("UPDATE shareables SET visibility = 'link' WHERE id = ?")
    .run(skill.id)
  return skill
}

test('offers get_skill and read_skill_file, and tells the agent to read the skill first, only while skills are on', async () => {
  const initialize = {
    protocolVersion: '2025-06-18',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  }
  const listTools = async () =>
    (await callMcp('u1', 'tools/list')).result!.tools as Array<{
      name: string
      outputSchema: unknown
    }>

  const onList = await listTools()
  const onInit = await callMcp('u1', 'initialize', initialize)
  state.devFlags = ''
  const offTools = (await listTools()).map((tool) => tool.name)
  const offInit = await callMcp('u1', 'initialize', initialize)

  expect(onList.map((tool) => tool.name)).toEqual(
    expect.arrayContaining(['get_skill', 'read_skill_file']),
  )
  expect(onInit.result?.instructions).toMatch(/call get_skill/)
  for (const tool of onList.filter((entry) => entry.name.includes('skill'))) {
    const json = JSON.stringify(tool.outputSchema)
    for (const keyword of ['minLength', 'minimum', 'maximum', 'pattern'])
      expect(json, `${tool.name}: ${keyword}`).not.toContain(`"${keyword}":`)
  }
  expect(offTools).not.toContain('get_skill')
  expect(offTools).not.toContain('read_skill_file')
  expect(offInit.result).not.toHaveProperty('instructions')
})

test("get_skill returns the destination project's default as text and structured content, and records the read", async () => {
  const skill = await linkSkill()
  setProjectDefault(skill.id)

  const result = await callTool('u2', 'get_skill', { project_id: 'p1' })

  expect(result.isError).toBeUndefined()
  expect(result.structuredContent?.source).toBe('project')
  const body = SkillGetResponseSchema.parse(result.structuredContent?.skill)
  expect(body).toMatchObject({
    id: skill.id,
    name: 'weekly-report',
    skill_md: SKILL_FOLDER['SKILL.md'],
    scripts_approved: true,
    version: { number: 1, folder_sha256: skill.folder_sha256 },
  })
  const text = result.content[0]!.text
  expect(text).toContain(SKILL_FOLDER['SKILL.md'])
  expect(text).toContain(
    '- scripts/fetch_rates.py (script: run it with run_skill_script)',
  )
  expect(() => JSON.parse(text)).toThrow()
  expect(rows('SELECT user_id, surface FROM skill_reads')).toEqual([
    { user_id: 'u2', surface: 'mcp' },
  ])
})

test('get_skill tells the agent when a commit of the source waits because it changes scripts, and when the skill went back to an earlier version', async () => {
  const skill = await linkSkill()
  const waiting = 'b'.repeat(40)
  const rolledBack = 'c'.repeat(40)
  sqliteRef
    .current!.prepare(
      `INSERT INTO skill_sources (shareable_id, repository, path, ref, commit_sha, follower_id, checked_at, waiting_commit, waiting_scripts, rolled_back_commit)
       VALUES (?, 'acme/skills', 'notes', NULL, ?, 'u1', '2026-01-01T00:00:00.000Z', ?, '["/scripts/count_words.py"]', ?)`,
    )
    .run(skill.id, 'a'.repeat(40), waiting, rolledBack)

  const result = await callTool('u2', 'get_skill', { skill_id: skill.id })

  expect(result.structuredContent?.skill).toMatchObject({
    following: {
      waiting_commit: waiting,
      waiting_scripts: ['/scripts/count_words.py'],
      rolled_back_commit: rolledBack,
    },
  })
  expect(result.content[0]!.text).toContain(
    'Scripts failed far more often in the version from commit ccccccc of its source, so the skill went back to the version before it. Commit bbbbbbb of its source changes /scripts/count_words.py, so it waits until someone who can update the skill brings it in',
  )
})

test('get_skill without a project answers your own default, or no skill', async () => {
  const skill = await linkSkill()

  const none = await callTool('u2', 'get_skill')
  sqliteRef
    .current!.prepare(
      `INSERT INTO user_default_skills (user_id, workspace_id, skill_shareable_id, set_at)
     VALUES ('u2', 'ws1', ?, '2026-01-01T00:00:00.000Z')`,
    )
    .run(skill.id)
  const own = await callTool('u2', 'get_skill')
  const versionAlone = await callTool('u2', 'get_skill', { version: 1 })

  expect(none.structuredContent).toEqual({ source: null, skill: null })
  expect(none.content[0]!.text).toMatch(/Write without one/)
  expect(own.structuredContent?.source).toBe('user')
  expect(versionAlone.isError).toBe(true)
})

test("another workspace reads a skill's SKILL.md and references, and its scripts are refused with skill-not-approved", async () => {
  const skill = await linkSkill()

  const outsiderGet = await callTool('x1', 'get_skill', { skill_id: skill.id })
  const reference = await callTool('x1', 'read_skill_file', {
    skill_id: skill.id,
    path: 'references/format.md',
  })
  const script = await callTool('x1', 'read_skill_file', {
    skill_id: skill.id,
    path: 'scripts/count_words.py',
  })
  const ownScript = await callTool('u1', 'read_skill_file', {
    skill_id: skill.id,
    path: 'scripts/count_words.py',
  })

  expect(outsiderGet.structuredContent?.skill).toMatchObject({
    skill_md: SKILL_FOLDER['SKILL.md'],
    scripts_approved: false,
  })
  expect(outsiderGet.content[0]!.text).toContain(
    '- scripts/fetch_rates.py (script, not approved here)',
  )
  expect(reference.structuredContent).toMatchObject({
    path: '/references/format.md',
    encoding: 'utf-8',
    content: SKILL_FOLDER['references/format.md'],
  })
  expect(reference.content[0]!.text).toBe(SKILL_FOLDER['references/format.md'])
  expect(script.isError).toBe(true)
  expect(JSON.parse(script.content[0]!.text).error).toMatchObject({
    code: 'skill-not-approved',
    message: expect.stringMatching(/Continue without the script/),
  })
  expect(ownScript.structuredContent).toMatchObject({
    content: SKILL_FOLDER['scripts/count_words.py'],
    script: true,
  })
})
