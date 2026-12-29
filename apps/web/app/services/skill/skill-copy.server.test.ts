import type { DatabaseSync } from 'node:sqlite'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import {
  ApiErrorResponseSchema,
  SkillCopyResponseSchema,
  SkillGetResponseSchema,
} from '@artifactshare/contract'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import type { SessionUser } from '~/lib/user'
import { sessionUser } from '~/test/auth-fixtures'
import { fakeGitHub, type FakeGitHubRepository } from '~/test/github-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { routeContext } from '~/test/route-args'
import { publishSkillFolder, seedSkillWorkspaces } from '~/test/skill-fixtures'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const state = vi.hoisted(() => ({ bucket: null as R2Bucket | null }))
vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  return {
    env: {
      BETTER_AUTH_URL: 'https://example.com',
      APP_ENV: 'development',
      DB: createD1MockFromSqliteRef(sqliteRef),
      DEV_FLAGS: 'skills',
      get BUCKET() {
        return state.bucket
      },
    },
  }
})
import { loadAuditEventsPage } from '~/modules/membership'
import { deleteShareable } from '~/modules/organize'
import { action as copyAction } from '~/routes/api.cli.skills.$id.copy'
import { mcpSkillsFlags } from '~/services/mcp/identity.server'
import { createMcpServer } from '~/services/mcp/server.server'
import { setDefaultSkill } from './skill-defaults.server'
import { skillPageDetails } from './skill-page.server'
import { followSkillSources } from './skill-source.server'

const AT = '2026-01-01T00:00:00.000Z'
const FIRST = '1'.repeat(40)
const SECOND = '2'.repeat(40)
const person = (id: string) =>
  sessionUser({
    id,
    email: `${id}@example.test`,
    hd: 'example.com',
    selfUploadEnabled: true,
  })
const owner = person('u1')
const member = person('u2')
const admin = person('u3')
const outsider = sessionUser({
  id: 'x1',
  email: 'x1@example.test',
  workspaceId: 'ws2',
  hd: 'example.org',
  selfUploadEnabled: true,
})
const skillMd = (body: string) =>
  `---\nname: weekly-report\ndescription: Writes the weekly report.\n---\n\n${body}\n`
const TEAM = {
  'SKILL.md': skillMd('Start with decisions.'),
  'references/format.md': '# Format\n',
}
const NEWER = {
  'SKILL.md': skillMd('Start with decisions, then risks.'),
  'references/format.md': '# Format\n',
}
const MINE = {
  'SKILL.md': skillMd('Start with my own numbers.'),
  'references/format.md': '# Format\n',
}

let db: Kysely<DB>
let repository: FakeGitHubRepository

beforeEach(() => {
  const created = createMigratedInMemoryDb()
  sqliteRef.current = created.sqlite
  db = created.db
  state.bucket = r2OnMemory()
  seedSkillWorkspaces(created.sqlite)
  created.sqlite.exec(
    "UPDATE workspaces SET self_upload_enabled = 1, plan = 'team' WHERE id IN ('ws1', 'ws2')",
  )
  repository = {
    head: FIRST,
    refs: { 'refs/heads/main': FIRST },
    commits: { [FIRST]: githubFolder('Start with decisions.') },
  }
  vi.stubGlobal('fetch', fakeGitHub({ 'acme/skills': repository }).fetcher)
})

afterEach(() => {
  vi.unstubAllGlobals()
  sqliteRef.current?.close()
  sqliteRef.current = null
})

function githubFolder(body: string) {
  return [{ path: 'skills/report/SKILL.md', content: skillMd(body) }]
}

function rows<T>(query: string, ...params: string[]) {
  return sqliteRef.current!.prepare(query).all(...params) as T[]
}

function run(query: string, ...params: string[]) {
  sqliteRef.current!.prepare(query).run(...params)
}

async function workspaceSkill(folder: Record<string, string> = TEAM) {
  const skill = await publishSkillFolder(owner, folder, { container_id: 'p1' })
  shareWithWorkspace(skill.id)
  return skill
}

function shareWithWorkspace(skillId: string) {
  run("UPDATE shareables SET visibility = 'workspace' WHERE id = ?", skillId)
  run(
    'INSERT INTO workspace_skill_settings (workspace_id, default_skill_shareable_id, updated_at) VALUES (?, ?, ?)',
    'ws1',
    skillId,
    AT,
  )
}

function copy(
  user: SessionUser,
  skillId: string,
  body: unknown = {},
  cliAuthority: CliAuthority | null = null,
) {
  return copyAction({
    request: new Request(
      `https://artifactshare.test/api/cli/skills/${skillId}/copy`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
      },
    ),
    context: routeContext({ user, authSource: 'bearer', cliAuthority }),
    params: { id: skillId },
  } as never)
}

async function copied(response: Response) {
  expect(response.status).toBe(200)
  return SkillCopyResponseSchema.parse(await response.json())
}

async function refused(response: Response) {
  const { error } = ApiErrorResponseSchema.parse(await response.json())
  return { status: response.status, code: error.code, details: error.details }
}

function skillRow(skillId: string) {
  return rows<{
    owner_id: string
    visibility: string
    container_id: string
    number: number
    folder_sha256: string
    source_url: string | null
  }>(
    `SELECT shareables.owner_user_id AS owner_id, shareables.visibility, shareables.container_id,
            versions.number, skill_versions.folder_sha256, skill_versions.source_url
       FROM shareables
       JOIN versions ON versions.id = shareables.current_version_id
       JOIN skill_versions ON skill_versions.version_id = versions.id
      WHERE shareables.id = ?`,
    skillId,
  )[0]
}

function filesOf(skillId: string, number: number) {
  return rows<{ path: string; sha256: string; r2_key: string }>(
    `SELECT path, sha256, r2_key FROM version_files
      WHERE version_id = (SELECT id FROM versions WHERE shareable_id = ? AND number = ?)
      ORDER BY path`,
    skillId,
    String(number),
  )
}

function skillsCount() {
  return rows<{ n: number }>(
    "SELECT COUNT(*) AS n FROM shareables WHERE artifact_kind = 'skill'",
  )[0]!.n
}

function storageUsed() {
  return rows<{ storage_used_bytes: number }>(
    "SELECT storage_used_bytes FROM workspaces WHERE id = 'ws1'",
  )[0]!.storage_used_bytes
}

async function storedKeys() {
  const listed = await state.bucket!.list()
  return listed.objects.map((object) => object.key).sort()
}

async function copyLog() {
  const { events } = await loadAuditEventsPage(db, 'ws1', 1)
  return events
    .filter((event) => event.action === 'skill.version.publish')
    .filter((event) => event.detail.skillSource === 'copy')
    .map((event) => ({
      actor: event.actor?.id,
      version: event.detail.skillVersion,
      copiedFromName: event.detail.copiedFromName,
    }))
}

async function pageOrigin(user: SessionUser, skillId: string) {
  const row = rows<{ current_version_id: string }>(
    'SELECT current_version_id FROM shareables WHERE id = ?',
    skillId,
  )[0]!
  const page = await skillPageDetails(db, user, {
    id: skillId,
    versionId: row.current_version_id,
  })
  return { copiedFrom: page?.copiedFrom, canCopy: page?.canCopy }
}

async function getSkillAsAnAi(userId: string) {
  const server = createMcpServer({
    identity: { userId, clientId: null, scopes: [], mode: 'dev' },
    readOnly: false,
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
      body: JSON.stringify({
        jsonrpc: '2.0',
        id: 1,
        method: 'tools/call',
        params: { name: 'get_skill', arguments: {} },
      }),
    }),
  )
  const { result } = (await response.json()) as {
    result: { structuredContent: { source: string; skill: unknown } }
  }
  const skill = SkillGetResponseSchema.parse(result.structuredContent.skill)
  return { source: result.structuredContent.source, skillMd: skill.skill_md }
}

test('a member who can only open a workspace skill gets a private copy of its current version, owned by them, made from the same stored files', async () => {
  const team = await workspaceSkill()
  const current = await publishSkillFolder(owner, NEWER, { skill_id: team.id })
  const keysBefore = await storedKeys()
  const storageBefore = storageUsed()

  const result = await copied(await copy(member, team.id))

  expect(result).toMatchObject({
    name: 'weekly-report',
    visibility: 'private',
    version_number: 1,
    folder_sha256: current.folder_sha256,
    created: true,
    copied_from: { id: team.id, name: 'weekly-report', version_number: 2 },
  })
  expect(skillRow(result.id)).toEqual({
    owner_id: 'u2',
    visibility: 'private',
    container_id: 'inbox-u2',
    number: 1,
    folder_sha256: current.folder_sha256,
    source_url: null,
  })
  expect(filesOf(result.id, 1)).toEqual(filesOf(team.id, 2))
  expect(await storedKeys()).toEqual(keysBefore)
  expect(storageUsed()).toBe(storageBefore)
  expect(
    rows('SELECT * FROM skill_copies WHERE shareable_id = ?', result.id),
  ).toEqual([
    {
      shareable_id: result.id,
      source_shareable_id: team.id,
      source_version_id: current.version_id,
      source_name: 'weekly-report',
      source_number: 2,
      copied_at: expect.any(String),
    },
  ])
  expect(await copyLog()).toEqual([
    {
      actor: 'u2',
      version: 1,
      copiedFromName: 'weekly-report',
    },
  ])
  expect(await pageOrigin(member, result.id)).toEqual({
    copiedFrom: { id: team.id, name: 'weekly-report', number: 2 },
    canCopy: false,
  })
  expect(await pageOrigin(member, team.id)).toEqual({
    copiedFrom: null,
    canCopy: true,
  })
})

test('the member edits the copy and makes it their default; their AI reads the copy while everyone else keeps the original', async () => {
  const team = await workspaceSkill()
  const mine = await copied(await copy(member, team.id))

  const edited = await publishSkillFolder(member, MINE, { skill_id: mine.id })
  const madeDefault = await setDefaultSkill(db, member, {
    projectId: null,
    skillId: mine.id,
  })

  expect(edited).toMatchObject({ id: mine.id, version_number: 2 })
  expect(madeDefault.kind).toBe('ok')
  expect(await getSkillAsAnAi('u2')).toEqual({
    source: 'user',
    skillMd: MINE['SKILL.md'],
  })
  expect(await getSkillAsAnAi('u1')).toEqual({
    source: 'workspace',
    skillMd: TEAM['SKILL.md'],
  })
  expect(await getSkillAsAnAi('u3')).toEqual({
    source: 'workspace',
    skillMd: TEAM['SKILL.md'],
  })
  expect(skillRow(team.id)?.number).toBe(1)
})

test('copying a skill that follows GitHub gives a copy that does not follow, so new commits reach only the original', async () => {
  const followed = await publishSkillFolder(
    owner,
    {},
    {
      container_id: 'p1',
      source: 'github:acme/skills/skills/report',
      follow: 'follow',
    },
  )
  shareWithWorkspace(followed.id)

  const mine = await copied(await copy(member, followed.id))
  repository.commits[SECOND] = githubFolder('Start with decisions, then risks.')
  repository.head = SECOND
  repository.refs['refs/heads/main'] = SECOND
  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

  expect(
    rows('SELECT * FROM skill_sources WHERE shareable_id = ?', mine.id),
  ).toEqual([])
  expect(skillRow(mine.id)).toMatchObject({ number: 1, source_url: null })
  expect(skillRow(followed.id)?.number).toBe(2)
})

test('copying again returns the copy already made, and a different skill of the same name is refused with a link to it', async () => {
  const team = await workspaceSkill()
  const first = await copied(await copy(member, team.id))
  const again = await copied(await copy(member, team.id))

  const ownSameName = await publishSkillFolder(admin, MINE)
  const clash = await refused(await copy(admin, team.id))

  expect(again).toMatchObject({
    id: first.id,
    created: false,
    copied_from: { id: team.id, name: 'weekly-report', version_number: 1 },
  })
  expect(await copyLog()).toHaveLength(1)
  expect(clash).toEqual({
    status: 409,
    code: 'skill_name_taken',
    details: { skill: { id: ownSameName.id, name: 'weekly-report' } },
  })
})

test('a member can copy into a project they can post to, where the copy is shared with that project', async () => {
  const team = await workspaceSkill()

  const result = await copied(await copy(member, team.id, { project_id: 'p1' }))

  expect(result).toMatchObject({ visibility: 'project', created: true })
  expect(skillRow(result.id)).toMatchObject({
    owner_id: 'u2',
    container_id: 'p1',
  })
})

test('a skill the member cannot open, a skill of another workspace, and an agent credential are refused, and nothing is made', async () => {
  const privateSkill = await publishSkillFolder(owner, TEAM)
  const team = await workspaceSkill(NEWER)
  const elsewhere = await publishSkillFolder(outsider, TEAM)
  const agent: CliAuthority = {
    kind: 'agent',
    familyId: 'f1',
    workspaceId: 'ws1',
    projectId: 'p1',
    projectNameSnapshot: 'Reports',
    agentProfileId: 'a1',
  }
  const before = skillsCount()

  const results = [
    await refused(await copy(member, privateSkill.id)),
    await refused(await copy(member, elsewhere.id)),
    await refused(await copy(outsider, team.id)),
    await refused(await copy(member, team.id, {}, agent)),
    await refused(await copy(member, team.id, { project_id: 7 })),
  ].map(({ status, code }) => ({ status, code }))

  expect(results).toEqual([
    { status: 404, code: 'not-found' },
    { status: 404, code: 'not-found' },
    { status: 404, code: 'not-found' },
    { status: 403, code: 'scope-denied' },
    { status: 400, code: 'invalid-request' },
  ])
  expect(skillsCount()).toBe(before)
  expect(await copyLog()).toEqual([])
})

test('once the original is deleted, the copy keeps its files and names its origin as plain text', async () => {
  const team = await workspaceSkill()
  const mine = await copied(await copy(member, team.id))
  const keysOfCopy = filesOf(mine.id, 1).map((file) => file.r2_key)
  run(
    'DELETE FROM workspace_skill_settings WHERE default_skill_shareable_id = ?',
    team.id,
  )

  const deleted = await deleteShareable(db, owner, team.id)

  expect(deleted.kind).toBe('ok')
  expect(await storedKeys()).toEqual(expect.arrayContaining(keysOfCopy))
  expect(await pageOrigin(member, mine.id)).toEqual({
    copiedFrom: { id: null, name: 'weekly-report', number: 1 },
    canCopy: false,
  })
})

test('the origin links only for a viewer who can still open the original', async () => {
  const team = await workspaceSkill()
  const mine = await copied(await copy(member, team.id, { project_id: 'p1' }))
  run("UPDATE shareables SET visibility = 'private' WHERE id = ?", team.id)

  expect((await pageOrigin(owner, mine.id)).copiedFrom).toEqual({
    id: team.id,
    name: 'weekly-report',
    number: 1,
  })
  expect((await pageOrigin(member, mine.id)).copiedFrom).toEqual({
    id: null,
    name: 'weekly-report',
    number: 1,
  })
})
