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
import { action as listAction, loader as listLoader } from './skills'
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

function applyOfficial(starter: string, user = member) {
  return listAction(
    actionArgs({
      user,
      request: new Request('https://artifactshare.test/skills', {
        method: 'POST',
        body: new URLSearchParams({ intent: 'use-official-skill', starter }),
      }),
    }) as never,
  )
}

test('using an official skill from the list makes it the member’s default once, and the list shows it only among the official skills', async () => {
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
  const before = await list()
  expect(before.canAdd).toBe(true)
  expect(before.officials.map((official) => official.instance)).toEqual([
    null,
    null,
    null,
  ])

  expect(await applyOfficial('fluent')).toMatchObject({
    data: { ok: true, code: 'used', created: true },
  })
  expect(await applyOfficial('fluent', owner)).toMatchObject({
    data: { ok: true, code: 'used', created: false },
  })

  for (const user of [member, owner]) {
    const after = await list(user)
    expect(after.catalog.skills).toEqual([])
    expect(after.catalog.chain.effective).toBe('user')
    expect(after.officials[1]).toMatchObject({
      starter: 'fluent',
      instance: { name: 'fluent' },
      myDefault: true,
    })
  }
})

test('using an official skill is refused, without touching GitHub, when the member cannot add one, says so when GitHub cannot be read, and a starter that is not official is a bad request', async () => {
  vi.stubGlobal('fetch', () => {
    throw new Error('no fetch expected')
  })
  const blocked = { ...member, selfUploadEnabled: false }
  expect((await list(blocked)).canAdd).toBe(false)
  expect(await applyOfficial('carbon', blocked)).toMatchObject({
    data: { ok: false, code: 'self-upload-disabled' },
    init: { status: 403 },
  })
  expect(await status(() => applyOfficial('acme'))).toBe(400)
  vi.stubGlobal('fetch', fakeGitHub({}).fetcher)
  expect(await applyOfficial('carbon')).toMatchObject({
    data: { ok: false, code: 'official-failed' },
    init: { status: 409 },
  })
  state.devFlags = ''
  expect(await status(() => applyOfficial('carbon'))).toBe(404)
})
