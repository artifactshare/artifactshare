import type { DatabaseSync } from 'node:sqlite'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import { SkillGetResponseSchema } from '@artifactshare/contract'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import delegatedAccess from '~/lib/delegated-access.json'
import { computeTextSha256Hex } from '~/lib/sha256'
import { sessionUser } from '~/test/auth-fixtures'
import { fakeGitHub } from '~/test/github-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import {
  SKILL_FOLDER,
  publishSkillFolder,
  seedSkillWorkspaces,
  shareSkill,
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
      BETTER_AUTH_URL: 'https://example.com',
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
import { mcpSkillsFlags } from './identity.server'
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
  readOnly = false,
) {
  const server = createMcpServer({
    identity: { userId, clientId: null, scopes: [], mode: 'dev' },
    readOnly,
    ...(await mcpSkillsFlags(db, userId)),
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

async function sharedSkill() {
  const skill = await publishSkillFolder(owner)
  shareSkill(sqliteRef.current!, skill.id)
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
  expect(onList.map((tool) => tool.name)).toContain('set_default_skill')
  expect(offTools).not.toContain('set_default_skill')
  expect(offTools).not.toContain('get_skill')
  expect(offTools).not.toContain('read_skill_file')
  expect(offInit.result).not.toHaveProperty('instructions')
})

test("get_skill returns the destination project's default as text and structured content, and records the read", async () => {
  const skill = await sharedSkill()
  setProjectDefault(skill.id)

  const result = await callTool('u2', 'get_skill', { project_id: 'p1' })

  expect(result.isError).toBeUndefined()
  expect(result.structuredContent?.source).toBe('project')
  const body = SkillGetResponseSchema.parse(result.structuredContent?.skill)
  expect(body).toMatchObject({
    id: skill.id,
    name: 'weekly-report',
    url: `https://artifactshare.test/skills/${skill.id}`,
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

test('get_skill tells the agent when the skill went back to an earlier version', async () => {
  const skill = await sharedSkill()
  const rolledBack = 'c'.repeat(40)
  sqliteRef
    .current!.prepare(
      `INSERT INTO skill_sources (shareable_id, repository, path, ref, commit_sha, checked_at, rolled_back_commit)
       VALUES (?, 'acme/skills', 'notes', NULL, ?, '2026-01-01T00:00:00.000Z', ?)`,
    )
    .run(skill.id, 'a'.repeat(40), rolledBack)

  const result = await callTool('u2', 'get_skill', { skill_id: skill.id })

  expect(result.structuredContent?.skill).toMatchObject({
    following: { rolled_back_commit: rolledBack },
  })
  expect(result.content[0]!.text).toContain(
    'Scripts failed far more often in the version from commit ccccccc of its source, so the skill went back to the version before it.',
  )
})

test('get_skill without a project answers your own default, or no skill', async () => {
  const skill = await sharedSkill()

  const none = await callTool('u2', 'get_skill')
  sqliteRef
    .current!.prepare(
      `INSERT INTO user_default_skills (user_id, workspace_id, skill_shareable_id, set_at)
     VALUES ('u2', 'ws1', ?, '2026-01-01T00:00:00.000Z')`,
    )
    .run(skill.id)
  const own = await callTool('u2', 'get_skill')
  const versionAlone = await callTool('u2', 'get_skill', { version: 1 })

  expect(none.structuredContent).toMatchObject({
    source: null,
    skill: null,
    more_candidates: false,
  })
  expect(none.content[0]!.text).toMatch(/without one/)
  expect(own.structuredContent?.source).toBe('user')
  expect(versionAlone.isError).toBe(true)
})

test("another workspace reads a skill's SKILL.md and references, and its scripts are refused with skill-not-approved", async () => {
  const skill = await sharedSkill()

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

async function workspaceSkill() {
  const skill = await publishSkillFolder(owner)
  sqliteRef
    .current!.prepare(
      "UPDATE shareables SET visibility = 'workspace' WHERE id = ?",
    )
    .run(skill.id)
  return skill
}

test('get_skill with no default lists the workspace skills to choose from, and reads one by name', async () => {
  const skill = await workspaceSkill()

  const none = await callTool('u2', 'get_skill')
  const byName = await callTool('u2', 'get_skill', { name: 'WEEKLY-REPORT' })
  const unknown = await callTool('u2', 'get_skill', { name: 'nothing' })

  expect(none.structuredContent).toEqual({
    source: null,
    skill: null,
    candidates: [
      {
        id: skill.id,
        name: 'weekly-report',
        title: 'weekly-report',
        description: "Writes the weekly report from the team's notes.",
      },
    ],
    more_candidates: false,
    resolution: { project: null, user: null, workspace: null, used: null },
  })
  expect(none.content[0]!.text).toContain(
    `weekly-report (name weekly-report, skill_id ${skill.id})`,
  )
  expect(byName.structuredContent?.source).toBe('requested')
  expect(byName.structuredContent?.skill).toMatchObject({ id: skill.id })
  expect(unknown.structuredContent).toMatchObject({
    skill: null,
    name_match: 'none',
    candidates: [{ id: skill.id }],
  })
  expect(unknown.content[0]!.text).toContain('Ask the user which skill')
})

test('get_skill says which default applies and why the others do not', async () => {
  const projectSkill = await workspaceSkill()
  const ownSkill = await publishSkillFolder(owner, {
    ...SKILL_FOLDER,
    'SKILL.md': SKILL_FOLDER['SKILL.md'].replace('weekly-report', 'own-style'),
  })
  setProjectDefault(projectSkill.id)
  sqliteRef
    .current!.prepare(
      `INSERT INTO user_default_skills (user_id, workspace_id, skill_shareable_id, set_at)
     VALUES ('u1', 'ws1', ?, '2026-01-01T00:00:00.000Z')`,
    )
    .run(ownSkill.id)

  const inProject = await callTool('u1', 'get_skill', { project_id: 'p1' })
  const outside = await callTool('u1', 'get_skill')
  const requested = await callTool('u1', 'get_skill', {
    skill_id: ownSkill.id,
  })

  expect(inProject.structuredContent?.resolution).toEqual({
    project: {
      id: projectSkill.id,
      name: 'weekly-report',
      title: 'weekly-report',
    },
    user: { id: ownSkill.id, name: 'own-style', title: 'own-style' },
    workspace: null,
    used: 'project',
  })
  expect(inProject.content[0]!.text).toContain(
    `Defaults checked in order: the project's default "weekly-report" (used), your own default "own-style" (not used), the workspace's default (not set).`,
  )
  expect(outside.structuredContent?.resolution).toMatchObject({
    project: null,
    used: 'user',
  })
  expect(requested.structuredContent).not.toHaveProperty('resolution')
})

test('set_default_skill changes a default only where web and CLI allow it, and says what changed', async () => {
  const skill = await workspaceSkill()

  const mine = await callTool('u2', 'set_default_skill', {
    target: 'mine',
    skill_id: skill.id,
  })
  const memberProject = await callTool('u2', 'set_default_skill', {
    target: 'project',
    project_id: 'p1',
    skill_id: skill.id,
  })
  const memberWorkspace = await callTool('u2', 'set_default_skill', {
    target: 'workspace',
    skill_id: skill.id,
  })
  const managerProject = await callTool('u1', 'set_default_skill', {
    target: 'project',
    project_id: 'p1',
    skill_id: skill.id,
  })
  const adminWorkspace = await callTool('u3', 'set_default_skill', {
    target: 'workspace',
    skill_id: skill.id,
  })
  const outsiderProject = await callTool('x1', 'set_default_skill', {
    target: 'project',
    project_id: 'p1',
    skill_id: null,
  })
  const missingProject = await callTool('u1', 'set_default_skill', {
    target: 'project',
    skill_id: null,
  })

  expect(mine.structuredContent).toEqual({
    target: 'mine',
    project: null,
    skill: { id: skill.id, name: 'weekly-report' },
  })
  expect(mine.content[0]!.text).toContain(
    'Saved. Your own default skill is now "weekly-report".',
  )
  expect(memberProject.isError).toBe(true)
  expect(memberProject.content[0]!.text).toContain('"code": "forbidden"')
  expect(memberWorkspace.isError).toBe(true)
  expect(memberWorkspace.content[0]!.text).toContain('"code": "forbidden"')
  expect(managerProject.structuredContent).toEqual({
    target: 'project',
    project: { id: 'p1', name: 'Reports' },
    skill: { id: skill.id, name: 'weekly-report' },
  })
  expect(managerProject.content[0]!.text).toContain(
    'Saved. Files posted to "Reports" now follow "weekly-report"',
  )
  expect(adminWorkspace.structuredContent).toMatchObject({
    target: 'workspace',
    members_using: 2,
  })
  expect(adminWorkspace.content[0]!.text).toContain(
    '2 members have no default of their own',
  )
  expect(outsiderProject.content[0]!.text).toContain('"code": "not-found"')
  expect(missingProject.content[0]!.text).toContain('"code": "invalid-input"')
  expect(
    rows(
      'SELECT project_container_id, skill_shareable_id FROM project_default_skills',
    ),
  ).toEqual([{ project_container_id: 'p1', skill_shareable_id: skill.id }])

  const cleared = await callTool('u2', 'set_default_skill', {
    target: 'mine',
    skill_id: null,
  })
  expect(cleared.structuredContent?.skill).toBeNull()
  expect(rows('SELECT user_id FROM user_default_skills')).toEqual([])
})

test("get_skill falls back to the workspace's default skill", async () => {
  const skill = await workspaceSkill()
  sqliteRef
    .current!.prepare(
      `INSERT INTO workspace_skill_settings (workspace_id, default_skill_shareable_id, follow_sources, updated_at)
       VALUES ('ws1', ?, 1, '2026-01-01T00:00:00.000Z')`,
    )
    .run(skill.id)

  const result = await callTool('u2', 'get_skill')

  expect(result.structuredContent?.source).toBe('workspace')
  expect(result.content[0]!.text).toContain(
    "This is the workspace's default skill.",
  )
})

test('get_skill tells the agent to ask the user about a newer commit of a pinned skill', async () => {
  const skill = await workspaceSkill()
  sqliteRef
    .current!.prepare(
      `INSERT INTO skill_sources (shareable_id, repository, path, ref, commit_sha, checked_at, follows, newer_commit)
       VALUES (?, 'acme/skills', 'notes', NULL, ?, '2026-01-01T00:00:00.000Z', 0, ?)`,
    )
    .run(skill.id, 'a'.repeat(40), 'b'.repeat(40))

  const result = await callTool('u2', 'get_skill', { skill_id: skill.id })
  const nothingNewer = await callTool('u2', 'update_skill', {
    skill_id: 'missing0000',
  })

  expect(result.structuredContent?.skill).toMatchObject({
    following: { follows: false, newer_commit: 'b'.repeat(40) },
  })
  expect(result.content[0]!.text).toContain(
    'ask the user whether to update the skill to that commit',
  )
  expect(nothingNewer.isError).toBe(true)
})

test('list_skills lists the skills the user can open with the default their AI falls back to, only while skills are on', async () => {
  const skill = await publishSkillFolder(owner)
  setProjectDefault(skill.id)

  const listed = await callTool('u1', 'list_skills')
  expect(listed.isError).toBeUndefined()
  expect(listed.structuredContent).toEqual({
    skills: [
      expect.objectContaining({
        id: skill.id,
        name: 'weekly-report',
        audience: { kind: 'only_owner', mine: true },
        defaults: [{ kind: 'project', project: { id: 'p1', name: 'Reports' } }],
        has_scripts: true,
        made_count: 0,
      }),
    ],
    default_chain: {
      project: null,
      user: null,
      workspace: null,
      effective: null,
    },
    officials: expect.arrayContaining([
      expect.objectContaining({ id: 'carbon', skill_id: null }),
    ]),
  })
  expect(
    (await callTool('u2', 'list_skills')).structuredContent?.skills,
  ).toEqual([])

  const one = await callTool('u1', 'list_skills', { skill_id: skill.id })
  expect(one.structuredContent).toMatchObject({
    skill: { id: skill.id },
    asks: [
      { prompt: 'Use the weekly-report skill to make <what you need> as HTML' },
      { prompt: 'Make <what you need> as HTML' },
    ],
    made: [],
  })
  expect(
    (await callTool('u2', 'list_skills', { skill_id: skill.id })).isError,
  ).toBe(true)

  state.devFlags = ''
  const { result } = await callMcp('u1', 'tools/list')
  const tools = (result?.tools ?? []) as Array<{ name: string }>
  expect(tools.map((t) => t.name)).not.toContain('list_skills')
})

test('serves the skills a user can open over the MCP skills extension, only while skills are on for the workspace', async () => {
  const skill = await workspaceSkill()
  const root = `skill://${skill.id}/weekly-report`
  const initialize = {
    protocolVersion: '2025-11-25',
    capabilities: {},
    clientInfo: { name: 'test', version: '1' },
  }
  const init = await callMcp('u2', 'initialize', initialize)
  const listed = await callMcp('u2', 'skills/list')
  const got = await callMcp('u2', 'skills/get', { uri: `${root}/SKILL.md` })
  const skillMd = await callMcp('u2', 'resources/read', {
    uri: `${root}/SKILL.md`,
  })
  const reference = await callMcp('u2', 'resources/read', {
    uri: `${root}/references/format.md`,
  })
  state.devFlags = ''
  const offInit = await callMcp('u2', 'initialize', initialize)
  const offList = await callMcp('u2', 'skills/list')

  expect(init.result?.capabilities).toMatchObject({
    extensions: { 'io.modelcontextprotocol/skills': {} },
  })
  expect(listed.result?.skills).toEqual([
    {
      uri: `${root}/SKILL.md`,
      frontmatter: {
        name: 'weekly-report',
        description: "Writes the weekly report from the team's notes.",
      },
      resources: expect.arrayContaining([
        {
          uri: `${root}/SKILL.md`,
          digest: `sha256:${await computeTextSha256Hex(SKILL_FOLDER['SKILL.md'])}`,
          size: SKILL_FOLDER['SKILL.md'].length,
        },
        expect.objectContaining({ uri: `${root}/scripts/count_words.py` }),
      ]),
    },
  ])
  expect(got.result?.skill).toEqual(
    (listed.result?.skills as unknown[] | undefined)?.[0],
  )
  expect(skillMd.result?.contents).toEqual([
    {
      uri: `${root}/SKILL.md`,
      mimeType: 'text/markdown',
      text: SKILL_FOLDER['SKILL.md'],
    },
  ])
  expect(reference.result?.contents).toEqual([
    expect.objectContaining({ text: SKILL_FOLDER['references/format.md'] }),
  ])
  expect(rows('SELECT user_id, surface, choice FROM skill_reads')).toEqual([
    { user_id: 'u2', surface: 'mcp', choice: 'chosen' },
  ])
  expect(offInit.result?.capabilities).not.toHaveProperty('extensions')
  expect(offList.error).toMatchObject({ code: -32601 })
})

test('the skills extension withholds scripts from another workspace and skills the user cannot open', async () => {
  const skill = await sharedSkill()
  const root = `skill://${skill.id}/weekly-report`

  const reference = await callMcp('x1', 'resources/read', {
    uri: `${root}/references/format.md`,
  })
  const script = await callMcp('x1', 'resources/read', {
    uri: `${root}/scripts/count_words.py`,
  })
  const ownScript = await callMcp('u1', 'resources/read', {
    uri: `${root}/scripts/count_words.py`,
  })
  sqliteRef
    .current!.prepare('DELETE FROM shareable_grants WHERE shareable_id = ?')
    .run(skill.id)
  const closed = await callMcp('x1', 'resources/read', {
    uri: `${root}/references/format.md`,
  })
  const closedGet = await callMcp('x1', 'skills/get', {
    uri: `${root}/SKILL.md`,
  })

  expect(reference.result?.contents).toEqual([
    expect.objectContaining({ text: SKILL_FOLDER['references/format.md'] }),
  ])
  expect(script.error).toBeDefined()
  expect(ownScript.result?.contents).toEqual([
    expect.objectContaining({ text: SKILL_FOLDER['scripts/count_words.py'] }),
  ])
  expect(closed.error).toBeDefined()
  expect(closedGet.error).toBeDefined()
})

test('the skills extension lists the SKILL.md frontmatter verbatim, so clients can check it against the file', async () => {
  const skillMd = `---
name: weekly-report
description: Writes the weekly report from the team's notes.
license: MIT
metadata:
  author: artifactshare
  version: "1.1.0"
---

# Weekly report
`
  const skill = await publishSkillFolder(owner, { 'SKILL.md': skillMd })

  const got = await callMcp('u1', 'skills/get', {
    uri: `skill://${skill.id}/weekly-report/SKILL.md`,
  })

  expect(got.result?.skill).toMatchObject({
    frontmatter: {
      name: 'weekly-report',
      description: "Writes the weekly report from the team's notes.",
      license: 'MIT',
      metadata: { author: 'artifactshare', version: '1.1.0' },
    },
  })
})

test('the skills extension serves each file byte for byte, so a SKILL.md or file that starts with a BOM matches its digest', async () => {
  const bom = '\uFEFF'
  const skill = await publishSkillFolder(owner, {
    'SKILL.md': `${bom}${SKILL_FOLDER['SKILL.md']}`,
    'references/format.md': `${bom}${SKILL_FOLDER['references/format.md']}`,
  })
  const root = `skill://${skill.id}/weekly-report`

  const got = await callMcp('u1', 'skills/get', { uri: `${root}/SKILL.md` })
  const manifest = (
    got.result!.skill as { resources: Array<{ uri: string; digest: string }> }
  ).resources
  const served = await Promise.all(
    ['SKILL.md', 'references/format.md'].map(async (path) => {
      const read = await callMcp('u1', 'resources/read', {
        uri: `${root}/${path}`,
      })
      const [content] = read.result!.contents as Array<{ text: string }>
      return {
        uri: `${root}/${path}`,
        digest: `sha256:${await computeTextSha256Hex(content!.text)}`,
      }
    }),
  )

  expect(manifest).toEqual(
    expect.arrayContaining(served.map((file) => expect.objectContaining(file))),
  )
})

test('an AI sees the official skills before anyone adds them, and making one its default or reading it by name adds it once', async () => {
  const commit = 'c'.repeat(40)
  vi.stubGlobal(
    'fetch',
    fakeGitHub({
      'artifactshare/skills': {
        head: commit,
        refs: { 'refs/heads/main': commit },
        commits: {
          [commit]: [
            {
              path: 'skills/carbon/SKILL.md',
              content:
                '---\nname: carbon\ndescription: Carbon look.\n---\n\n# Carbon\n',
            },
          ],
        },
      },
    }).fetcher,
  )
  const officials = async () =>
    (await callTool('u2', 'list_skills')).structuredContent!
      .officials as Array<{
      id: string
      skill_id: string | null
    }>
  expect((await officials()).map(({ id, skill_id }) => [id, skill_id])).toEqual(
    [
      ['fluent', null],
      ['carbon', null],
      ['dads', null],
    ],
  )
  expect(
    rows("SELECT id FROM shareables WHERE artifact_kind = 'skill'"),
  ).toEqual([])

  const saved = await callTool('u2', 'set_default_skill', {
    target: 'mine',
    skill_id: 'carbon',
  })
  expect(saved.isError).toBeFalsy()
  const id = (saved.structuredContent!.skill as { id: string }).id
  expect((await officials())[1]).toMatchObject({ id: 'carbon', skill_id: id })

  const read = await callTool('u1', 'get_skill', { name: 'Carbon' })
  expect(read.structuredContent).toMatchObject({
    source: 'requested',
    skill: { id, name: 'carbon' },
  })
  const byId = await callTool('u1', 'get_skill', { skill_id: 'carbon' })
  expect(byId.structuredContent).toMatchObject({ skill: { id } })
  expect(
    rows("SELECT id FROM shareables WHERE artifact_kind = 'skill'"),
  ).toHaveLength(1)
  expect(
    rows(`SELECT user_id FROM skill_reads WHERE skill_shareable_id = '${id}'`),
  ).toHaveLength(2)
  vi.unstubAllGlobals()
})

test('the delegated access table names every tool, under what its hints say it does', async () => {
  const { result } = await callMcp('u1', 'tools/list')
  const tools = result?.tools as {
    name: string
    annotations: { readOnlyHint: boolean }
  }[]
  const { read, write, delete: remove } = delegatedAccess.mcpTools

  expect(tools.map((tool) => tool.name).sort()).toEqual(
    [...read, ...write, ...remove].sort(),
  )
  expect(
    tools
      .filter((tool) => tool.annotations.readOnlyHint)
      .map((tool) => tool.name)
      .sort(),
  ).toEqual([...read].sort())
})

test('a read-only connection offers the reading tools and refuses the others by name', async () => {
  const { read, write, delete: remove } = delegatedAccess.mcpTools
  const { result } = await callMcp('u1', 'tools/list', {}, true)
  expect(
    (result as { tools: { name: string }[] }).tools
      .map((tool) => tool.name)
      .sort(),
  ).toEqual([...read].sort())

  for (const name of [...write, ...remove]) {
    const refused = await callMcp(
      'u1',
      'tools/call',
      { name, arguments: {} },
      true,
    )
    expect(JSON.stringify(refused)).toContain(`${name} disabled`)
  }
})
