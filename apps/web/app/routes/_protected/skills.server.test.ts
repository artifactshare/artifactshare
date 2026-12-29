import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { fakeGitHub } from '~/test/github-fixtures'
import { actionArgs, loaderArgs } from '~/test/route-args'
import { publishSkillFolder, seedSkillWorkspaces } from '~/test/skill-fixtures'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const state = vi.hoisted(() => ({
  bucket: null as R2Bucket | null,
  devFlags: 'skills',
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
import { action as defaultAction } from '../api.cli.skills.default'
import { loader as listLoader } from './skills'
import { loader as officialLoader } from './skills.official.$starterId'
import { loader as detailLoader } from './skills.$id'
import { loader as aboutLoader } from './skills.about'

const owner = sessionUser({ hd: 'example.com', selfUploadEnabled: true })
const member = sessionUser({
  id: 'u2',
  email: 'u2@example.test',
  hd: 'example.com',
  selfUploadEnabled: true,
})

function shareWithWorkspace(id: string) {
  sqliteRef
    .current!.prepare(
      "UPDATE shareables SET visibility = 'workspace' WHERE id = ?",
    )
    .run(id)
}

const folder = (name: string) => ({
  'SKILL.md': `---\nname: ${name}\ndescription: Writes ${name}.\n---\n\n# ${name}\n\nStep one.\n`,
  'scripts/check.py': 'print(1)\n',
})

beforeEach(() => {
  const fixture = createMigratedInMemoryDb()
  sqliteRef.current = fixture.sqlite
  state.bucket = r2OnMemory()
  state.devFlags = 'skills'
  seedSkillWorkspaces(fixture.sqlite)
})

afterEach(() => {
  vi.unstubAllGlobals()
  sqliteRef.current?.close()
  sqliteRef.current = null
})

async function status(read: () => Promise<unknown>) {
  try {
    await read()
    return 200
  } catch (error) {
    if (error instanceof Response) return error.status
    throw error
  }
}

const list = (user = member) => listLoader(loaderArgs({ user }) as never)
const detail = async (id: string, user = member) =>
  (await detailLoader(loaderArgs({ user, params: { id } }) as never)).data
const about = (user = member) => aboutLoader(loaderArgs({ user }) as never)

test('every skills page is not found where skills are off', async () => {
  const { id } = await publishSkillFolder(owner, folder('minutes'))
  state.devFlags = ''
  expect(await status(list)).toBe(404)
  expect(await status(() => detail(id, owner))).toBe(404)
  expect(await status(about)).toBe(404)
})

test('the list shows a member only the skills they can open', async () => {
  const shared = await publishSkillFolder(owner, folder('minutes'))
  shareWithWorkspace(shared.id)
  await publishSkillFolder(owner, folder('drafts'))

  const seen = await list()
  expect(seen.catalog.skills.map((skill) => skill.id)).toEqual([shared.id])
  expect(seen.catalog.skills[0]).toMatchObject({
    audience: { kind: 'workspace' },
    hasScripts: true,
    mine: false,
  })
  expect((await list(owner)).catalog.skills).toHaveLength(2)
  expect(await status(about)).toBe(200)
})

test('a skill the viewer cannot open is not found on its page', async () => {
  const hidden = await publishSkillFolder(owner, folder('drafts'))
  expect(await status(() => detail(hidden.id))).toBe(404)
  expect(await status(() => detail('missing'))).toBe(404)
})

test('the skill page carries the catalog entry, the asks and the default controls', async () => {
  const { id } = await publishSkillFolder(owner, folder('minutes'))
  shareWithWorkspace(id)
  const page = await detail(id)
  expect(page.skill).toMatchObject({ id, name: 'minutes' })
  expect(page.asks).toEqual([{ kind: 'named' }])
  expect(page.skillMd?.text).toContain('Step one.')
  expect(page.page).toMatchObject({ myDefault: false, defaultFor: [] })
  expect(page.page.files.map((file) => file.path)).toContain(
    '/scripts/check.py',
  )
  expect(page).not.toHaveProperty('versionId')
})

const seed = (statement: string, ...values: string[]) =>
  sqliteRef.current!.prepare(statement).run(...values)
const AT = '2026-12-01T00:00:00.000Z'

test.each([
  [
    'a chat app',
    () => {
      seed(
        "INSERT INTO oauthClient (id, clientId, redirectUris, createdAt) VALUES ('c1', 'chat', '[]', ?)",
        AT,
      )
      seed(
        "INSERT INTO oauthConsent (id, clientId, userId, scopes, createdAt) VALUES ('g1', 'chat', ?, 'openid', ?)",
        member.id,
        AT,
      )
    },
  ],
  [
    'the CLI',
    () =>
      seed(
        "INSERT INTO cli_family_authorities (family_id, user_id, preset, approved_at, status, created_at, updated_at) VALUES ('f1', ?, 'unrestricted', ?, 'active', ?, ?)",
        member.id,
        AT,
        AT,
        AT,
      ),
  ],
])(
  'the list asks to connect an AI, then to try a skill, until a skill is read (%s)',
  async (_name, connect) => {
    const { id } = await publishSkillFolder(owner, folder('minutes'))
    expect((await list()).setup).toBe('connect')
    connect()
    expect((await list()).setup).toBe('try')
    expect((await list(owner)).setup).toBe('connect')
    const version = sqliteRef
      .current!.prepare('SELECT id FROM versions WHERE shareable_id = ?')
      .get(id) as { id: string }
    seed(
      "INSERT INTO skill_reads (id, user_id, skill_shareable_id, version_id, surface, read_at) VALUES ('r1', ?, ?, ?, 'mcp', ?)",
      member.id,
      id,
      version.id,
      AT,
    )
    expect((await list()).setup).toBe('done')
  },
)

test('someone who cannot upload is not asked to connect an AI', async () => {
  const viewer = { ...member, selfUploadEnabled: false }
  expect((await list(viewer)).setup).toBe('done')
})

function makeMyDefault(skillId: string, user = member) {
  return defaultAction(
    actionArgs({
      user,
      request: new Request(
        'https://artifactshare.test/api/cli/skills/default',
        {
          method: 'PUT',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ skill_id: skillId }),
        },
      ),
    }) as never,
  )
}

const officialPage = (starterId: string, user = member) =>
  officialLoader(loaderArgs({ user, params: { starterId } }) as never)

function skillCount() {
  return sqliteRef
    .current!.prepare(
      "SELECT count(*) AS n FROM shareables WHERE artifact_kind = 'skill'",
    )
    .get()
}

test('the list and an official skill’s page show it without adding it, and making it a default from its page adds it once for the workspace', async () => {
  vi.stubGlobal('fetch', () => {
    throw new Error('no fetch expected')
  })
  const before = await list()
  expect(before.officials.map((official) => official.instance)).toEqual([
    null,
    null,
    null,
  ])
  expect(await officialPage('fluent')).toEqual({
    starter: 'fluent',
    canAdd: true,
  })
  expect(skillCount()).toEqual({ n: 0 })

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
              path: 'skills/fluent/SKILL.md',
              content:
                '---\nname: fluent\ndescription: Fluent look.\n---\n\n# Fluent\n',
            },
          ],
        },
      },
    }).fetcher,
  )
  const saved = await makeMyDefault('fluent')
  expect(saved.status).toBe(200)
  const body = (await saved.json()) as { skill: { id: string; name: string } }
  expect(body).toMatchObject({ project_id: null, skill: { name: 'fluent' } })
  expect((await makeMyDefault('fluent', owner)).status).toBe(200)
  expect(skillCount()).toEqual({ n: 1 })

  for (const user of [member, owner]) {
    const after = await list(user)
    expect(after.catalog.skills).toEqual([])
    expect(after.catalog.chain.effective).toBe('user')
    expect(after.officials[0]).toMatchObject({
      starter: 'fluent',
      instance: { id: body.skill.id, name: 'fluent' },
      myDefault: true,
    })
    const page = await officialPage('fluent', user).catch(
      (error: unknown) => error,
    )
    expect(page).toBeInstanceOf(Response)
    expect((page as Response).headers.get('Location')).toBe(
      `/skills/${body.skill.id}`,
    )
  }
})

test('making an official skill a default is refused, without touching GitHub, when the workspace cannot add skills, and says so when GitHub cannot be read', async () => {
  vi.stubGlobal('fetch', () => {
    throw new Error('no fetch expected')
  })
  const blocked = { ...member, selfUploadEnabled: false }
  expect(await officialPage('carbon', blocked)).toEqual({
    starter: 'carbon',
    canAdd: false,
  })
  const refused = await makeMyDefault('carbon', blocked)
  expect(refused.status).toBe(403)
  expect(await refused.json()).toMatchObject({
    error: { code: 'self-upload-disabled' },
  })
  expect(await status(() => officialPage('acme'))).toBe(404)
  expect((await makeMyDefault('acme')).status).toBe(400)
  vi.stubGlobal('fetch', fakeGitHub({}).fetcher)
  const failed = await makeMyDefault('carbon')
  expect(failed.status).toBe(409)
  expect(await failed.json()).toMatchObject({
    error: { code: 'source-unavailable' },
  })
  expect(skillCount()).toEqual({ n: 0 })
  state.devFlags = ''
  expect(await status(() => officialPage('carbon'))).toBe(404)
})
