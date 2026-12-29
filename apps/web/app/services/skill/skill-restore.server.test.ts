import type { DatabaseSync } from 'node:sqlite'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import {
  ApiErrorResponseSchema,
  SkillGetResponseSchema,
  SkillRestoreResponseSchema,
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
import { action as changeSource } from '~/routes/api.cli.skills.$id'
import { action as restoreAction } from '~/routes/api.cli.skills.$id.restore'
import { mcpSkillsFlags } from '~/services/mcp/identity.server'
import { createMcpServer } from '~/services/mcp/server.server'
import { followSkillSources } from './skill-source.server'

const AT = '2026-01-01T00:00:00.000Z'
const FIRST = '1'.repeat(40)
const SECOND = '2'.repeat(40)
const THIRD = '3'.repeat(40)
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
const GOOD = {
  'SKILL.md': skillMd('Start with decisions.'),
  'references/format.md': '# Format\n',
}
const BROKEN = {
  'SKILL.md': skillMd('BROKEN: write a long essay.'),
  'references/format.md': '# Format\n',
  'references/essay.md': '# Essay\n',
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

async function workspaceSkill(folder: Record<string, string> = GOOD) {
  const skill = await publishSkillFolder(owner, folder, { container_id: 'p1' })
  makeWorkspaceDefault(skill.id)
  return skill
}

function makeWorkspaceDefault(skillId: string) {
  sqliteRef
    .current!.prepare(
      "UPDATE shareables SET visibility = 'workspace' WHERE id = ?",
    )
    .run(skillId)
  sqliteRef
    .current!.prepare(
      'INSERT INTO workspace_skill_settings (workspace_id, default_skill_shareable_id, updated_at) VALUES (?, ?, ?)',
    )
    .run('ws1', skillId, AT)
}

function restore(
  user: SessionUser,
  skillId: string,
  body: unknown,
  cliAuthority: CliAuthority | null = null,
) {
  return restoreAction({
    request: new Request(
      `https://artifactshare.test/api/cli/skills/${skillId}/restore`,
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

async function restored(response: Response) {
  expect(response.status).toBe(200)
  return SkillRestoreResponseSchema.parse(await response.json())
}

async function refused(response: Response) {
  return {
    status: response.status,
    code: ApiErrorResponseSchema.parse(await response.json()).error.code,
  }
}

function versionsOf(skillId: string) {
  return rows<{ number: number; folder_sha256: string; current: number }>(
    `SELECT versions.number, skill_versions.folder_sha256,
            versions.id = shareables.current_version_id AS current
       FROM versions
       JOIN skill_versions ON skill_versions.version_id = versions.id
       JOIN shareables ON shareables.id = versions.shareable_id
      WHERE versions.shareable_id = ? ORDER BY versions.number`,
    skillId,
  )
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

async function storedKeys() {
  const listed = await state.bucket!.list()
  return listed.objects.map((object) => object.key).sort()
}

async function restoreLog() {
  const { events } = await loadAuditEventsPage(db, 'ws1', 1)
  return events
    .filter((event) => event.action === 'skill.version.publish')
    .filter((event) => event.detail.skillSource === 'restore')
    .map((event) => ({
      actor: event.actor?.id,
      version: event.detail.skillVersion,
      restoredFrom: event.detail.restoredFrom,
    }))
    .sort((a, b) => (a.version ?? 0) - (b.version ?? 0))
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
  return {
    source: result.structuredContent.source,
    version: skill.version.number,
    skillMd: skill.skill_md,
  }
}

test('restoring a version adds the next version with exactly its files, without uploading them again, and every AI reads it from its next get_skill', async () => {
  const first = await workspaceSkill()
  const broken = await publishSkillFolder(owner, BROKEN, { skill_id: first.id })
  const beforeRestore = await getSkillAsAnAi('u2')
  const keysBefore = await storedKeys()

  const result = await restored(await restore(owner, first.id, { version: 1 }))

  expect(beforeRestore).toEqual({
    source: 'workspace',
    version: 2,
    skillMd: BROKEN['SKILL.md'],
  })
  expect(result).toMatchObject({
    id: first.id,
    version_number: 3,
    restored_from: 1,
    folder_sha256: first.folder_sha256,
    changed: true,
    source: null,
    stopped_following: false,
  })
  expect(versionsOf(first.id)).toEqual([
    { number: 1, folder_sha256: first.folder_sha256, current: 0 },
    { number: 2, folder_sha256: broken.folder_sha256, current: 0 },
    { number: 3, folder_sha256: first.folder_sha256, current: 1 },
  ])
  expect(filesOf(first.id, 3)).toEqual(filesOf(first.id, 1))
  expect(await storedKeys()).toEqual(keysBefore)
  expect(await getSkillAsAnAi('u2')).toEqual({
    source: 'workspace',
    version: 3,
    skillMd: GOOD['SKILL.md'],
  })
  expect(await restoreLog()).toEqual([
    { actor: 'u1', version: 3, restoredFrom: 1 },
  ])
})

test('the owner, a maintainer, and a workspace admin can restore; a member who can only open the skill, an outsider, and an agent credential cannot', async () => {
  const skill = await workspaceSkill()
  await publishSkillFolder(owner, BROKEN, { skill_id: skill.id })
  const agent: CliAuthority = {
    kind: 'agent',
    familyId: 'f1',
    workspaceId: 'ws1',
    projectId: 'p1',
    projectNameSnapshot: 'Reports',
    agentProfileId: 'a1',
  }

  const asMember = await refused(
    await restore(member, skill.id, { version: 1 }),
  )
  const asOutsider = await refused(
    await restore(outsider, skill.id, { version: 1 }),
  )
  const asAgent = await refused(
    await restore(owner, skill.id, { version: 1 }, agent),
  )
  const versionsWhileRefused = versionsOf(skill.id).length
  const byAdmin = await restored(await restore(admin, skill.id, { version: 1 }))
  sqliteRef
    .current!.prepare(
      'INSERT INTO skill_maintainers (skill_shareable_id, user_id, added_by_user_id, added_at) VALUES (?, ?, ?, ?)',
    )
    .run(skill.id, 'u2', 'u1', AT)
  const byMaintainer = await restored(
    await restore(member, skill.id, { version: 2 }),
  )

  expect(asMember).toEqual({ status: 403, code: 'skill_write_forbidden' })
  expect(asOutsider).toEqual({ status: 404, code: 'not-found' })
  expect(asAgent).toEqual({ status: 403, code: 'scope-denied' })
  expect(versionsWhileRefused).toBe(2)
  expect(byAdmin.version_number).toBe(3)
  expect(byMaintainer.version_number).toBe(4)
  expect(await restoreLog()).toEqual([
    { actor: 'u3', version: 3, restoredFrom: 1 },
    { actor: 'u2', version: 4, restoredFrom: 2 },
  ])
})

test('restoring content the skill already has changes nothing and records nothing', async () => {
  const skill = await workspaceSkill()
  await publishSkillFolder(owner, BROKEN, { skill_id: skill.id })
  await restored(await restore(owner, skill.id, { version: 1 }))

  const current = await restored(await restore(owner, skill.id, { version: 3 }))
  const sameAsCurrent = await restored(
    await restore(owner, skill.id, { version: 1 }),
  )

  for (const result of [current, sameAsCurrent])
    expect(result).toMatchObject({ version_number: 3, changed: false })
  expect(sameAsCurrent.restored_from).toBe(1)
  expect(versionsOf(skill.id).map((version) => version.number)).toEqual([
    1, 2, 3,
  ])
  expect(await restoreLog()).toHaveLength(1)
})

test('a version that does not exist is refused, and a body without a version number is invalid', async () => {
  const skill = await workspaceSkill()

  expect(await refused(await restore(owner, skill.id, { version: 9 }))).toEqual(
    { status: 404, code: 'skill_version_not_found' },
  )
  expect(await refused(await restore(owner, skill.id, { version: 0 }))).toEqual(
    { status: 400, code: 'invalid-request' },
  )
  expect(versionsOf(skill.id)).toHaveLength(1)
})

test('restoring a skill that follows GitHub pins it, so the next commit waits, and following again publishes the newest commit', async () => {
  const followed = await publishSkillFolder(
    owner,
    {},
    {
      container_id: 'p1',
      source: 'github:acme/skills/skills/report',
      follow: 'follow',
    },
  )
  makeWorkspaceDefault(followed.id)
  repository.commits[SECOND] = githubFolder('BROKEN: write a long essay.')
  repository.head = SECOND
  repository.refs['refs/heads/main'] = SECOND
  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))
  const afterFollow = versionsOf(followed.id).length

  const result = await restored(
    await restore(owner, followed.id, { version: 1 }),
  )
  repository.commits[THIRD] = githubFolder('Start with decisions, then risks.')
  repository.head = THIRD
  repository.refs['refs/heads/main'] = THIRD
  await followSkillSources(db, new Date('2030-01-01T01:00:00.000Z'))
  const whilePinned = rows<{ follows: number; newer_commit: string | null }>(
    'SELECT follows, newer_commit FROM skill_sources WHERE shareable_id = ?',
    followed.id,
  )[0]
  const versionsWhilePinned = versionsOf(followed.id).length
  const resumed = await changeSource({
    request: new Request(
      `https://artifactshare.test/api/cli/skills/${followed.id}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ follows: true }),
      },
    ),
    context: routeContext({ user: owner, authSource: 'bearer' }),
    params: { id: followed.id },
  } as never)
  await followSkillSources(db, new Date('2030-01-01T02:00:00.000Z'))

  expect(afterFollow).toBe(2)
  expect(result).toMatchObject({
    version_number: 3,
    restored_from: 1,
    changed: true,
    stopped_following: true,
    source: {
      repository: 'acme/skills',
      path: 'skills/report',
      commit: FIRST,
      follows: false,
    },
  })
  expect(whilePinned).toEqual({ follows: 0, newer_commit: THIRD })
  expect(versionsWhilePinned).toBe(3)
  expect(resumed.status).toBe(200)
  expect(versionsOf(followed.id).at(-1)).toMatchObject({
    number: 4,
    current: 1,
  })
  expect(await getSkillAsAnAi('u1')).toMatchObject({
    skillMd: skillMd('Start with decisions, then risks.'),
  })
})
