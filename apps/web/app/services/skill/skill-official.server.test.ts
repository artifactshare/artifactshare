import type { DatabaseSync } from 'node:sqlite'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { skillStarter } from '~/lib/skill-starters'
import { sessionUser } from '~/test/auth-fixtures'
import { fakeGitHub } from '~/test/github-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { publishSkillFolder, seedSkillWorkspaces } from '~/test/skill-fixtures'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const state = vi.hoisted(() => ({ bucket: null as R2Bucket | null }))
vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  return {
    env: {
      APP_ENV: 'development',
      DB: createD1MockFromSqliteRef(sqliteRef),
      DEV_FLAGS: 'skills',
      get BUCKET() {
        return state.bucket
      },
    },
  }
})
import { skillCatalog } from './skill-catalog.server'
import { setDefaultSkill } from './skill-defaults.server'
import { chooseOfficialSkill, officialSkillsOf } from './skill-official.server'

const owner = sessionUser({ hd: 'example.com', selfUploadEnabled: true })
const member = sessionUser({
  id: 'u2',
  email: 'u2@example.test',
  hd: 'example.com',
  selfUploadEnabled: true,
})
const blocked = { ...member, selfUploadEnabled: false }
const carbon = skillStarter('carbon')
const COMMIT = 'c'.repeat(40)
let db: Kysely<DB>
let gitHub: ReturnType<typeof fakeGitHub>

beforeEach(() => {
  const fixture = createMigratedInMemoryDb()
  sqliteRef.current = fixture.sqlite
  db = fixture.db as Kysely<DB>
  state.bucket = r2OnMemory()
  seedSkillWorkspaces(fixture.sqlite)
  gitHub = fakeGitHub({
    'artifactshare/skills': {
      head: COMMIT,
      refs: { 'refs/heads/main': COMMIT },
      commits: {
        [COMMIT]: [
          {
            path: 'skills/carbon/SKILL.md',
            content:
              '---\nname: carbon\ndescription: Carbon look.\n---\n\n# Carbon\n',
          },
        ],
      },
    },
  })
  vi.stubGlobal('fetch', gitHub.fetcher)
})

afterEach(() => {
  vi.unstubAllGlobals()
  sqliteRef.current?.close()
  sqliteRef.current = null
})

const choose = (user = member) =>
  chooseOfficialSkill(db, user, carbon, () => {})

async function officialsFor(user = member) {
  return officialSkillsOf(await skillCatalog(db, { user, agent: null }))
}

function skillCount() {
  return sqliteRef
    .current!.prepare(
      "SELECT count(*) AS n FROM shareables WHERE artifact_kind = 'skill'",
    )
    .get()
}

test('the first member to use an official skill adds it once for the workspace, following its source, as their own default', async () => {
  const first = await choose(owner)
  expect(first).toMatchObject({ kind: 'ok', created: true })
  if (first.kind !== 'ok') return
  expect(
    sqliteRef
      .current!.prepare(
        'SELECT follows FROM skill_sources WHERE shareable_id = ?',
      )
      .get(first.id),
  ).toEqual({ follows: 1 })
  expect((await officialsFor(owner)).officials[0]).toEqual({
    starter: 'carbon',
    instance: expect.objectContaining({ id: first.id }),
    myDefault: true,
  })

  const fetches = gitHub.requests.length
  expect(await choose(member)).toEqual({
    kind: 'ok',
    id: first.id,
    created: false,
  })
  expect(gitHub.requests).toHaveLength(fetches)
  expect(skillCount()).toEqual({ n: 1 })
  const forMember = await officialsFor(member)
  expect(forMember.officials[0]?.myDefault).toBe(true)
  expect(forMember.others).toEqual([])
})

test('a copy whose current version no longer comes from the official folder is not the official skill', async () => {
  const edited = await publishSkillFolder(owner, {
    'SKILL.md': '---\nname: carbon\ndescription: Our Carbon.\n---\n\n# Ours\n',
  })
  sqliteRef
    .current!.prepare(
      "UPDATE shareables SET visibility = 'workspace' WHERE id = ?",
    )
    .run(edited.id)

  const before = await officialsFor(member)
  expect(before.officials[0]?.instance).toBeNull()
  expect(before.others.map((skill) => skill.id)).toEqual([edited.id])

  const used = await choose(member)
  expect(used).toMatchObject({ kind: 'ok', created: true })
  expect(used.kind === 'ok' && used.id).not.toBe(edited.id)
  expect(skillCount()).toEqual({ n: 2 })
})

test('a member who cannot add skills can use an official skill already in the workspace, and is refused only when it is not', async () => {
  vi.stubGlobal('fetch', () => {
    throw new Error('no fetch expected')
  })
  expect(await choose(blocked)).toEqual({ kind: 'self-upload-disabled' })
  expect(skillCount()).toEqual({ n: 0 })

  vi.stubGlobal('fetch', gitHub.fetcher)
  const added = await choose(owner)
  expect(await choose(blocked)).toMatchObject({
    kind: 'ok',
    id: added.kind === 'ok' ? added.id : null,
    created: false,
  })
})

test('when several official copies exist, the member’s own default comes first, then the most used', async () => {
  const added = await choose(owner)
  if (added.kind !== 'ok') throw new Error('not added')
  const catalog = await skillCatalog(db, { user: member, agent: null })
  const [entry] = catalog.skills
  const twin = (id: string, recentUserCount: number) => ({
    ...entry!,
    id,
    defaults: [],
    recentUserCount,
  })
  const pick = (skills: (typeof catalog)['skills']) =>
    officialSkillsOf({ ...catalog, skills }).officials[0]?.instance?.id

  expect(pick([twin('quiet', 0), twin('busy', 5)])).toBe('busy')
  expect(
    pick([
      twin('busy', 5),
      { ...twin('mine', 0), defaults: [{ kind: 'user' }] },
    ]),
  ).toBe('mine')

  await setDefaultSkill(db, member, { projectId: null, skillId: null })
  expect((await officialsFor(member)).officials[0]?.myDefault).toBe(false)
})
