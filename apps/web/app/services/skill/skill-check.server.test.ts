import type { DatabaseSync } from 'node:sqlite'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server'
import {
  ArtifactAppendResponseSchema,
  ArtifactUploadResponseSchema,
  ArtifactVersionUpdateResponseSchema,
  CLI_FOLLOWED_SKILL_HEADER,
  CLI_WITHOUT_SKILL_HEADER,
} from '@artifactshare/contract'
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
import type { CliAuthority } from '~/lib/cli-authority-policy'
import type { SessionUser } from '~/lib/user'
import { agentAuthority, sessionUser } from '~/test/auth-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { actionArgs, loaderArgs } from '~/test/route-args'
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
      BETTER_AUTH_URL: 'https://example.com',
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
import { action as appendAction } from '~/routes/api.cli.artifacts.$id.append'
import { action as updateAction } from '~/routes/api.shareables.$id.versions'
import { action as uploadAction } from '~/routes/api.shareables.uploads'
import { loader as skillGetLoader } from '~/routes/api.cli.skills.$id'
import { mcpSkillsFlags } from '~/services/mcp/identity.server'
import { createMcpServer } from '~/services/mcp/server.server'
import { versionSkillLabels } from './skill-read.server'

const owner = sessionUser({ hd: 'example.com', selfUploadEnabled: true })
const CLI: CliAuthority = { kind: 'unrestricted' }
const MEMO_FOLDER = {
  'SKILL.md': `---
name: memo
description: Writes a one-page memo.
---

# Memo
`,
}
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

function setProjectDefault(skillId: string) {
  sqliteRef
    .current!.prepare(
      `INSERT INTO project_default_skills (project_container_id, skill_shareable_id, set_by_id, set_at)
       VALUES ('p1', ?, 'u1', '2026-01-01T00:00:00.000Z')`,
    )
    .run(skillId)
}

function versionSkills() {
  return sqliteRef
    .current!.prepare(
      `SELECT version_skills.version_id, version_skills.skill_shareable_id,
              version_skills.skill_version_id, version_skills.source,
              skill_reads.surface
         FROM version_skills
         LEFT JOIN skill_reads ON skill_reads.id = version_skills.matched_read_id`,
    )
    .all()
}

async function cliRead(
  skillId: string,
  options: {
    version?: number
    authority?: CliAuthority
    choice?: 'default' | 'chosen'
  } = {},
) {
  const query = new URLSearchParams({
    ...(options.version ? { version: String(options.version) } : {}),
    ...(options.choice ? { choice: options.choice } : {}),
  })
  const response = await skillGetLoader(
    loaderArgs({
      url: `https://artifactshare.test/api/cli/skills/${skillId}?${query}`,
      params: { id: skillId },
      user: owner,
      authSource: 'bearer',
      cliAuthority: options.authority ?? CLI,
    }) as never,
  )
  expect(response.status).toBe(200)
}

async function cliShare(
  options: {
    projectId?: string
    user?: SessionUser
    authority?: CliAuthority | null
    withoutSkill?: boolean
    skill?: string
  } = {},
) {
  const form = new FormData()
  form.append(
    'file',
    new File(['# Weekly\n\nAll done.\n'], 'weekly.md', {
      type: 'text/markdown',
    }),
  )
  if (options.projectId) {
    form.set('container_id', options.projectId)
    form.set('visibility', 'project')
  } else form.set('visibility', 'workspace')
  const authority = options.authority === undefined ? CLI : options.authority
  const response = await uploadAction(
    actionArgs({
      request: new Request(
        'https://artifactshare.test/api/shareables/uploads',
        {
          method: 'POST',
          body: form,
          headers: {
            ...(options.withoutSkill
              ? { [CLI_WITHOUT_SKILL_HEADER]: '1' }
              : {}),
            ...(options.skill
              ? { [CLI_FOLLOWED_SKILL_HEADER]: options.skill }
              : {}),
          },
        },
      ),
      user: options.user ?? owner,
      authSource: authority === null ? 'cookie' : 'bearer',
      cliAuthority: authority,
    }) as never,
  )
  expect(response.status).toBe(200)
  return ArtifactUploadResponseSchema.parse(await response.json())
}

async function cliUpdate(artifactId: string) {
  const form = new FormData()
  form.append(
    'file',
    new File(['# Weekly\n\nRewritten.\n'], 'weekly.md', {
      type: 'text/markdown',
    }),
  )
  const response = await updateAction(
    actionArgs({
      request: new Request(
        `https://artifactshare.test/api/shareables/${artifactId}/versions`,
        { method: 'POST', body: form },
      ),
      params: { id: artifactId },
      user: owner,
      authSource: 'bearer',
      cliAuthority: CLI,
    }) as never,
  )
  expect(response.status).toBe(200)
  return ArtifactVersionUpdateResponseSchema.parse(await response.json())
}

async function cliAppend(artifactId: string) {
  const response = await appendAction(
    actionArgs({
      request: new Request(
        `https://artifactshare.test/api/cli/artifacts/${artifactId}/append`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ content: '\nOne more line.\n' }),
        },
      ),
      params: { id: artifactId },
      user: owner,
      authSource: 'bearer',
      cliAuthority: CLI,
    }) as never,
  )
  expect(response.status).toBe(200)
  return ArtifactAppendResponseSchema.parse(await response.json())
}

async function callTool(name: string, args: Record<string, unknown>) {
  const server = createMcpServer({
    identity: { userId: owner.id, clientId: null, scopes: [], mode: 'dev' },
    readOnly: false,
    ...(await mcpSkillsFlags(db, owner.id)),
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
        params: { name, arguments: args },
      }),
    }),
  )
  const { result } = (await response.json()) as {
    result: { structuredContent?: Record<string, unknown>; isError?: boolean }
  }
  expect(result.isError).toBeFalsy()
  return result.structuredContent!
}

describe('CLI shares', () => {
  test('record the default skill read before a share into the project', async () => {
    const report = await publishSkillFolder(owner)
    setProjectDefault(report.id)
    await cliRead(report.id)

    const shared = await cliShare({ projectId: 'p1' })

    expect(shared.skill_check).toMatchObject({
      status: 'match',
      used: { skill_id: report.id, name: 'weekly-report', version: 1 },
      expected: { skill_id: report.id, version: 1 },
    })
    expect(versionSkills()).toEqual([
      {
        version_id: shared.versionId,
        skill_shareable_id: report.id,
        skill_version_id: report.version_id,
        source: 'read',
        surface: 'cli',
      },
    ])
  })

  test('flag another skill read as the default, then follow the skill read by id for the update at the same URL', async () => {
    const report = await publishSkillFolder(owner)
    const memo = await publishSkillFolder(owner, MEMO_FOLDER)
    setProjectDefault(report.id)
    await cliRead(memo.id)

    const shared = await cliShare({ projectId: 'p1' })
    expect(shared.skill_check).toMatchObject({
      status: 'different_skill',
      used: { skill_id: memo.id, name: 'memo' },
      expected: { skill_id: report.id, name: 'weekly-report' },
    })
    expect(shared.skill_check?.message).toContain(
      `skill get ${report.id} --json`,
    )
    expect(shared.skill_check?.message).toContain(
      `update ${shared.id} <path> --expected-version ${shared.versionId}`,
    )

    await cliRead(report.id, { choice: 'chosen' })
    const updated = await cliUpdate(shared.id)
    expect(updated.skill_check?.status).toBe('chosen')
    expect(
      versionSkills().map((row) => [row.version_id, row.skill_shareable_id]),
    ).toEqual(
      expect.arrayContaining([
        [shared.versionId, memo.id],
        [updated.versionId, report.id],
      ]),
    )
  })

  test('record the skill named by the share over the one read last', async () => {
    const report = await publishSkillFolder(owner)
    const memo = await publishSkillFolder(owner, MEMO_FOLDER)
    await cliRead(report.id)
    await cliRead(memo.id)

    await cliShare({ skill: report.id })
    await cliShare()

    expect(versionSkills().map((row) => row.skill_shareable_id)).toEqual([
      report.id,
      memo.id,
    ])
  })

  test('report the default as not read when nothing was read', async () => {
    const report = await publishSkillFolder(owner)
    setProjectDefault(report.id)

    const shared = await cliShare({ projectId: 'p1' })

    expect(shared.skill_check).toMatchObject({
      status: 'not_read',
      expected: { skill_id: report.id },
    })
    expect(versionSkills()).toEqual([])
  })

  test('report an older version of the default skill', async () => {
    const report = await publishSkillFolder(owner)
    await publishSkillFolder(owner, {
      ...SKILL_FOLDER,
      'references/format.md': '# Format\n\nTwo headings per project.\n',
    })
    setProjectDefault(report.id)
    await cliRead(report.id, { version: 1 })

    const shared = await cliShare({ projectId: 'p1' })

    expect(shared.skill_check).toMatchObject({
      status: 'older_version',
      used: { version: 1 },
      expected: { version: 2 },
    })
  })

  test("compare a file outside projects with the sharer's own default", async () => {
    const memo = await publishSkillFolder(owner, MEMO_FOLDER)
    await cliRead(memo.id)

    expect((await cliShare()).skill_check?.status).toBe('no_default')

    sqliteRef
      .current!.prepare(
        `INSERT INTO user_default_skills (user_id, workspace_id, skill_shareable_id, set_at)
         VALUES ('u1', 'ws1', ?, '2026-01-01T00:00:00.000Z')`,
      )
      .run(memo.id)
    expect((await cliShare()).skill_check?.status).toBe('match')
  })

  test('check an append like any other new version', async () => {
    const report = await publishSkillFolder(owner)
    setProjectDefault(report.id)
    const shared = await cliShare({ projectId: 'p1' })
    await cliRead(report.id)

    const appended = await cliAppend(shared.id)

    expect(appended.skill_check?.status).toBe('match')
    expect(versionSkills()).toHaveLength(1)
  })

  test("prefer the sharing agent's own read", async () => {
    const inProject = { container_id: 'p1' }
    const report = await publishSkillFolder(owner, SKILL_FOLDER, inProject)
    const memo = await publishSkillFolder(owner, MEMO_FOLDER, inProject)
    setProjectDefault(report.id)
    sqliteRef.current!.exec(
      `INSERT INTO agent_profiles (id, user_id, workspace_id, created_at)
       VALUES ('agent-a', 'u1', 'ws1', '2026-01-01T00:00:00.000Z')`,
    )
    const agent = agentAuthority({
      projectId: 'p1',
      agentProfileId: 'agent-a',
    })
    await cliRead(report.id, { authority: agent })
    await cliRead(memo.id)

    const shared = await cliShare({ projectId: 'p1', authority: agent })

    expect(shared.skill_check?.status).toBe('match')
  })

  test('say nothing and record nothing while skills are off', async () => {
    const report = await publishSkillFolder(owner)
    setProjectDefault(report.id)
    await cliRead(report.id)
    state.devFlags = ''

    const shared = await cliShare({ projectId: 'p1' })

    expect(shared).not.toHaveProperty('skill_check')
    expect(versionSkills()).toEqual([])
  })

  test('keep the share when the check cannot be recorded', async () => {
    const report = await publishSkillFolder(owner)
    setProjectDefault(report.id)
    await cliRead(report.id)
    sqliteRef.current!.exec('DROP TABLE version_skills')
    const logged = vi.spyOn(console, 'error').mockImplementation(() => {})
    onTestFinished(() => logged.mockRestore())

    const shared = await cliShare({ projectId: 'p1' })

    expect(shared).not.toHaveProperty('skill_check')
    expect(shared.versionId).toBeTruthy()
    expect(logged).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'skill_check_failed' }),
    )
  })

  test('the version history names the skill a version followed to whoever can open it', async () => {
    const report = await publishSkillFolder(owner)
    setProjectDefault(report.id)
    await cliRead(report.id)
    const shared = await cliShare({ projectId: 'p1' })

    const forOwner = await versionSkillLabels(db, owner, [shared.versionId])
    const forOther = await versionSkillLabels(db, sessionUser({ id: 'u2' }), [
      shared.versionId,
    ])

    expect([...forOwner]).toEqual([
      [
        shared.versionId,
        {
          kind: 'catalog',
          id: report.id,
          title: 'weekly-report',
          version: 1,
        },
      ],
    ])
    expect([...forOther]).toEqual([])
  })

  test('the skill a version followed is named only to whoever can use it from the skills menu', async () => {
    const report = await publishSkillFolder(owner)
    setProjectDefault(report.id)
    await cliRead(report.id)
    const shared = await cliShare({ projectId: 'p1' })
    const opens = async (viewer: SessionUser) =>
      (await versionSkillLabels(db, viewer, [shared.versionId])).get(
        shared.versionId,
      )?.kind

    expect(await opens(owner)).toBe('catalog')

    shareSkill(sqliteRef.current!, report.id)
    expect(
      await opens(sessionUser({ id: 'x1', workspaceId: 'ws2' })),
    ).toBeUndefined()

    state.devFlags = ''
    expect(await opens(owner)).toBeUndefined()
  })

  test('a version that followed an unedited official skill copy is labelled official for every viewer', async () => {
    const report = await publishSkillFolder(owner)
    setProjectDefault(report.id)
    await cliRead(report.id)
    const shared = await cliShare({ projectId: 'p1' })
    const commit = 'a'.repeat(40)
    const setSourceUrl = (url: string | null) =>
      sqliteRef
        .current!.prepare(
          `UPDATE skill_versions SET source_url = ? WHERE version_id IN (SELECT skill_version_id FROM version_skills WHERE version_id = ?)`,
        )
        .run(url, shared.versionId)
    const label = async (viewer: SessionUser | null) =>
      (await versionSkillLabels(db, viewer, [shared.versionId])).get(
        shared.versionId,
      )
    const stranger = sessionUser({ id: 'x1', workspaceId: 'ws2' })

    setSourceUrl(
      `https://github.com/ArtifactShare/Skills/tree/${commit}/skills/carbon`,
    )
    expect(await label(owner)).toEqual({
      kind: 'official',
      starter: 'carbon',
    })
    expect(await label(stranger)).toEqual({
      kind: 'official',
      starter: 'carbon',
    })
    expect(await label(null)).toEqual({
      kind: 'official',
      starter: 'carbon',
    })
    state.devFlags = ''
    expect((await label(stranger))?.kind).toBe('official')
    state.devFlags = 'skills'

    setSourceUrl(
      `https://github.com/someone/skills/tree/${commit}/skills/carbon`,
    )
    expect(await label(stranger)).toBeUndefined()
    expect(await label(null)).toBeUndefined()

    setSourceUrl(null)
    expect((await label(owner))?.kind).toBe('catalog')
    expect(await label(stranger)).toBeUndefined()
    expect(await label(null)).toBeUndefined()
  })

  test('leave a share the user asked for without any skill unrecorded', async () => {
    const report = await publishSkillFolder(owner)
    setProjectDefault(report.id)
    await cliRead(report.id)

    const shared = await cliShare({ projectId: 'p1', withoutSkill: true })

    expect(shared).not.toHaveProperty('skill_check')
    expect(versionSkills()).toEqual([])
  })

  test('say nothing to a browser upload', async () => {
    const report = await publishSkillFolder(owner)
    setProjectDefault(report.id)
    await cliRead(report.id)

    const shared = await cliShare({ projectId: 'p1', authority: null })

    expect(shared).not.toHaveProperty('skill_check')
    expect(versionSkills()).toEqual([])
  })
})

describe('MCP shares', () => {
  test('record a get_skill read and compare it on share_artifact and update_artifact', async () => {
    const report = await publishSkillFolder(owner)
    setProjectDefault(report.id)
    await callTool('get_skill', { project_id: 'p1' })

    const shared = await callTool('share_artifact', {
      content: '# Weekly\n\nAll done.\n',
      project_id: 'p1',
    })
    expect(shared.skill_check).toMatchObject({
      status: 'match',
      used: { skill_id: report.id },
    })
    expect(versionSkills()).toEqual([
      expect.objectContaining({
        skill_shareable_id: report.id,
        surface: 'mcp',
      }),
    ])

    const updated = await callTool('update_artifact', {
      id: shared.id,
      content: '# Weekly\n\nRewritten.\n',
    })
    expect(updated.skill_check).toMatchObject({ status: 'match' })
    expect(versionSkills()).toHaveLength(2)
  })

  test('tie each version to the skill it names, whichever skill was read last', async () => {
    const report = await publishSkillFolder(owner)
    const memo = await publishSkillFolder(owner, MEMO_FOLDER)
    await callTool('get_skill', { skill_id: report.id })
    await callTool('get_skill', { skill_id: memo.id })
    sqliteRef.current!.exec(
      `UPDATE skill_reads SET read_at = '2026-01-01T00:00:00.000Z'
        WHERE skill_shareable_id = '${report.id}'`,
    )

    const first = await callTool('share_artifact', {
      content: '# Weekly\n\nAll done.\n',
      skill_id: report.id,
    })
    const second = await callTool('update_artifact', {
      id: first.id,
      content: '# Memo\n\nShort.\n',
      skill_id: 'memo',
    })
    const third = await callTool('append_artifact', {
      id: first.id,
      content: '\nMore.\n',
      skill_id: report.id,
    })
    const unread = await callTool('share_artifact', {
      content: '# Other\n\nText.\n',
      skill_id: 'never-read',
    })

    expect(first.skill_check).toMatchObject({ used: { skill_id: report.id } })
    expect(second.skill_check).toMatchObject({ used: { skill_id: memo.id } })
    expect(third.skill_check).toMatchObject({ used: { skill_id: report.id } })
    expect(unread).not.toHaveProperty('skill_check')
    expect(versionSkills().map((row) => row.skill_shareable_id)).toEqual([
      report.id,
      memo.id,
      report.id,
    ])
  })

  test('a version the user asked for without any skill is not tied to the skill read before it', async () => {
    const report = await publishSkillFolder(owner)
    setProjectDefault(report.id)
    await callTool('get_skill', { project_id: 'p1' })

    const shared = await callTool('share_artifact', {
      content: '# Weekly\n\nAll done.\n',
      project_id: 'p1',
      without_skill: true,
    })

    expect(shared).not.toHaveProperty('skill_check')
    expect(versionSkills()).toEqual([])
  })

  test('tell the agent to call get_skill when it did not read the default', async () => {
    const report = await publishSkillFolder(owner)
    setProjectDefault(report.id)

    const shared = await callTool('share_artifact', {
      content: '# Weekly\n\nAll done.\n',
      project_id: 'p1',
    })

    expect(shared.skill_check).toMatchObject({ status: 'not_read' })
    expect(
      String((shared.skill_check as { message: string }).message),
    ).toContain(`get_skill (skill_id "${report.id}")`)
  })

  test('say nothing and record nothing while skills are off', async () => {
    const report = await publishSkillFolder(owner)
    setProjectDefault(report.id)
    await callTool('get_skill', { project_id: 'p1' })
    state.devFlags = ''

    const shared = await callTool('share_artifact', {
      content: '# Weekly\n\nAll done.\n',
      project_id: 'p1',
    })

    expect(shared).not.toHaveProperty('skill_check')
    expect(versionSkills()).toEqual([])
  })
})
