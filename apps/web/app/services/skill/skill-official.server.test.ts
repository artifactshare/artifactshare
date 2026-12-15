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
import { skillListBody } from './skill-catalog-responses.server'
import { skillCatalog } from './skill-catalog.server'
import { setDefaultSkill } from './skill-defaults.server'
import { skillDefaultChain } from './skill-default-chain.server'
import {
  ensureOfficialSkill,
  markChainOfficial,
  officialIdsAmong,
  officialSkillsOf,
  resolveSkillId,
} from './skill-official.server'
import { chooseSkill, getSkill, type SkillReader } from './skill-read.server'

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

async function choose(user = member) {
  const resolved = await resolveSkillId(db, user, 'carbon')
  if (resolved.kind !== 'ok') return resolved
  const saved = await setDefaultSkill(db, user, {
    projectId: null,
    skillId: resolved.id,
  })
  return saved.kind === 'ok' ? resolved : saved
}

const reader = (user = member): SkillReader => ({
  user,
  surface: 'mcp',
  agent: null,
})

function skillReadCount() {
  return sqliteRef
    .current!.prepare('SELECT count(*) AS n FROM skill_reads')
    .get()
}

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

test('listing the skills, in the app or for an AI, shows every official skill and adds none', async () => {
  vi.stubGlobal('fetch', () => {
    throw new Error('no fetch expected')
  })
  const catalog = await skillCatalog(db, { user: member, agent: null })
  expect(officialSkillsOf(catalog).officials).toEqual(
    ['carbon', 'fluent', 'dads'].map((starter) => ({
      starter,
      instance: null,
      myDefault: false,
    })),
  )
  expect(skillListBody(catalog, 'https://app.test').officials).toEqual([
    {
      id: 'carbon',
      title: 'Carbon Design System',
      description: expect.any(String),
      skill_id: null,
    },
    expect.objectContaining({ id: 'fluent', skill_id: null }),
    expect.objectContaining({ id: 'dads', skill_id: null }),
  ])
  expect(skillCount()).toEqual({ n: 0 })
})

test('asking again and again for the same official skill adds it once', async () => {
  const results = []
  for (const user of [owner, member, owner, member])
    results.push(await ensureOfficialSkill(db, user, carbon))
  const [first, ...rest] = results
  expect(first).toMatchObject({ kind: 'ok', created: true })
  for (const later of rest)
    expect(later).toEqual({
      kind: 'ok',
      id: first?.kind === 'ok' ? first.id : null,
      created: false,
    })
  expect(skillCount()).toEqual({ n: 1 })
})

test('two first requests at the same moment can add two copies, and every later request lists and reuses the same one', async () => {
  const both = await Promise.all([
    ensureOfficialSkill(db, owner, carbon),
    ensureOfficialSkill(db, member, carbon),
  ])
  const ids = both.map((result) => (result.kind === 'ok' ? result.id : null))
  expect(ids).not.toContain(null)
  const listed = (await officialsFor(member)).officials[0]?.instance?.id
  expect(ids).toContain(listed)
  expect(await ensureOfficialSkill(db, owner, carbon)).toEqual({
    kind: 'ok',
    id: listed,
    created: false,
  })
  expect(
    (await officialsFor(owner)).others.filter(
      (skill) => skill.official !== null,
    ),
  ).toEqual([])
})

test.each([['carbon'], ['Carbon Design System'], ['ＣＡＲＢＯＮ']])(
  'an AI that asks for %s by name reads the official skill, added on that first read and recorded as read',
  async (name) => {
    const chosen = await chooseSkill(db, reader(), { kind: 'name', name })
    expect(chosen).toMatchObject({ kind: 'ok', source: 'requested' })
    const [only] = (await officialsFor(member)).officials
    expect(chosen.kind === 'ok' && chosen.skill.id).toBe(only?.instance?.id)
    expect(skillCount()).toEqual({ n: 1 })

    const read = await getSkill(db, reader(owner), 'carbon', null, 'chosen')
    expect(read).toMatchObject({
      kind: 'ok',
      skill: { id: only?.instance?.id, name: 'carbon' },
    })
    expect(skillReadCount()).toEqual({ n: 1 })
    expect(skillCount()).toEqual({ n: 1 })
  },
)

test('the Japanese title of an official skill reads it too', async () => {
  gitHub = fakeGitHub({
    'artifactshare/skills': {
      head: COMMIT,
      refs: { 'refs/heads/main': COMMIT },
      commits: {
        [COMMIT]: [
          {
            path: 'skills/dads/SKILL.md',
            content: '---\nname: dads\ndescription: DADS look.\n---\n',
          },
        ],
      },
    },
  })
  vi.stubGlobal('fetch', gitHub.fetcher)
  expect(
    await chooseSkill(db, reader(), {
      kind: 'name',
      name: 'デジタル庁デザインシステム',
    }),
  ).toMatchObject({ kind: 'ok', skill: { name: 'dads' } })
})

test('a name that is no official skill, or an agent token, adds nothing', async () => {
  vi.stubGlobal('fetch', () => {
    throw new Error('no fetch expected')
  })
  expect(
    await chooseSkill(db, reader(), { kind: 'name', name: 'carbonara' }),
  ).toMatchObject({ kind: 'no-skill', nameMatch: 'none' })
  const agent = {
    ...reader(),
    agent: { kind: 'agent', agentProfileId: 'p1' },
  } as unknown as SkillReader
  expect(
    await chooseSkill(db, agent, { kind: 'name', name: 'carbon' }),
  ).toMatchObject({ kind: 'no-skill' })
  expect(await getSkill(db, agent, 'carbon', null, 'chosen')).toEqual({
    kind: 'not-found',
  })
  expect(skillCount()).toEqual({ n: 0 })
})

test('a member of a workspace that cannot add skills reads nothing by an official name until someone adds it', async () => {
  vi.stubGlobal('fetch', () => {
    throw new Error('no fetch expected')
  })
  expect(
    await chooseSkill(db, reader(blocked), { kind: 'name', name: 'carbon' }),
  ).toMatchObject({ kind: 'no-skill' })
  expect(skillCount()).toEqual({ n: 0 })
})

test('the app marks an official skill among the defaults it shows, and leaves the chain an AI reads as it was', async () => {
  const used = await choose(member)
  if (used.kind !== 'ok') throw new Error(used.kind)
  const edited = await publishSkillFolder(owner, {
    'SKILL.md': '---\nname: carbon\ndescription: Our Carbon.\n---\n\n# Ours\n',
  })
  const viewer = { user: member, agent: null }
  const officials = await officialIdsAmong(db, viewer, [used.id, edited.id])
  expect([...officials]).toEqual([[used.id, 'carbon']])

  const chain = (await skillDefaultChain(db, viewer, null))!
  expect(chain.user).not.toHaveProperty('official')
  expect(markChainOfficial(chain, officials).user).toEqual({
    ...chain.user,
    official: 'carbon',
  })
})
