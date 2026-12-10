import type { DatabaseSync } from 'node:sqlite'
import {
  ApiErrorResponseSchema,
  SkillPublishResponseSchema,
} from '@artifactshare/contract'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import {
  fakeGitHub,
  type FakeGitHubRepository,
} from '~/test/github-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { routeContext } from '~/test/route-args'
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
import { action } from '~/routes/api.cli.skills'
import { followSkillSources } from './skill-source.server'

const AT = '2026-01-01T00:00:00.000Z'
const owner = sessionUser({ selfUploadEnabled: true, hd: 'example.com' })
const FIRST = '1'.repeat(40)
const SECOND = '2'.repeat(40)
const THIRD = '3'.repeat(40)
const SKILL_MD = (description: string) =>
  `---\nname: notes\ndescription: ${description}\n---\n# Notes\n`

let db: Kysely<DB>
let repository: FakeGitHubRepository

function commitOf(description: string, script = 'print(1)\n') {
  return [
    { path: 'README.md', content: '# Skills\n' },
    { path: 'skills/notes/SKILL.md', content: SKILL_MD(description) },
    { path: 'skills/notes/scripts/run.py', content: script },
  ]
}

beforeEach(() => {
  const created = createMigratedInMemoryDb()
  sqliteRef.current = created.sqlite
  db = created.db
  state.devFlags = 'skills'
  state.bucket = r2OnMemory()
  repository = {
    head: FIRST,
    refs: { 'refs/heads/main': FIRST, 'refs/tags/v1': FIRST },
    commits: { [FIRST]: commitOf('Takes notes.') },
  }
  const github = fakeGitHub({ 'acme/skills': repository })
  vi.stubGlobal('fetch', github.fetcher)
  created.sqlite.exec(`
    INSERT INTO workspaces (id, hd, name, created_at)
      VALUES ('ws1', 'example.com', 'Workspace', '${AT}');
    INSERT INTO users (
      id, email, email_verified, name, created_at, updated_at, workspace_id
    ) VALUES ('u1', 'u1@example.test', 1, 'Owner', '${AT}', '${AT}', 'ws1');
    INSERT INTO workspace_members (
      workspace_id, user_id, role, status, created_at, updated_at
    ) VALUES ('ws1', 'u1', 'member', 'active', '${AT}', '${AT}');
    UPDATE workspaces SET self_upload_enabled = 1 WHERE id = 'ws1';
    INSERT INTO artifact_containers (
      id, workspace_id, kind, owner_user_id, created_by_id, name, created_at,
      updated_at
    ) VALUES ('inbox-1', 'ws1', 'inbox', 'u1', 'u1', 'Files', '${AT}', '${AT}');
  `)
})

afterEach(() => {
  vi.unstubAllGlobals()
  sqliteRef.current?.close()
  sqliteRef.current = null
})

function publish(
  fields: Record<string, string>,
  folder: Record<string, string> = {},
) {
  const form = new FormData()
  for (const [name, value] of Object.entries(fields)) form.append(name, value)
  for (const [path, content] of Object.entries(folder))
    form.append('file', new File([content], path))
  return action({
    request: new Request('https://artifactshare.test/api/cli/skills', {
      method: 'POST',
      body: form,
    }),
    context: routeContext({ user: owner, authSource: 'bearer' }),
    params: {},
  } as never)
}

async function published(response: Response) {
  expect(response.status).toBe(200)
  return SkillPublishResponseSchema.parse(await response.json())
}

function rows(query: string, ...params: string[]) {
  return sqliteRef.current!.prepare(query).all(...params)
}

function versions(skillId: string) {
  return rows(
    `SELECT versions.number, skill_versions.description, skill_versions.source_url
       FROM versions JOIN skill_versions ON skill_versions.version_id = versions.id
      WHERE versions.shareable_id = ? ORDER BY versions.number`,
    skillId,
  )
}

function pushCommit(sha: string, description: string) {
  repository.commits[sha] = commitOf(description)
  repository.head = sha
  repository.refs['refs/heads/main'] = sha
}

const treeUrl = (sha: string) =>
  `https://github.com/acme/skills/tree/${sha}/skills/notes`

test('publishes a skill from a GitHub folder and follows it', async () => {
  const body = await published(
    await publish({
      source: 'https://github.com/acme/skills/tree/main/skills/notes',
    }),
  )

  expect(body).toMatchObject({
    name: 'notes',
    version_number: 1,
    created: true,
    changed: true,
    stopped_following: false,
    source: {
      repository: 'acme/skills',
      path: 'skills/notes',
      ref: 'main',
      commit: FIRST,
      url: treeUrl(FIRST),
    },
  })
  expect(
    rows(
      'SELECT path FROM version_files WHERE version_id = ? ORDER BY path',
      body.version_id,
    ),
  ).toEqual([{ path: '/SKILL.md' }, { path: '/scripts/run.py' }])
  expect(versions(body.id)).toEqual([
    { number: 1, description: 'Takes notes.', source_url: treeUrl(FIRST) },
  ])
  expect(
    rows(
      'SELECT repository, path, ref, commit_sha, follower_id, problem FROM skill_sources',
    ),
  ).toEqual([
    {
      repository: 'acme/skills',
      path: 'skills/notes',
      ref: 'main',
      commit_sha: FIRST,
      follower_id: 'u1',
      problem: null,
    },
  ])
})

test('moves a skill published from a folder onto its GitHub source without making a copy, and adds no version when nothing changed', async () => {
  const local = await published(
    await publish(
      {},
      { 'SKILL.md': SKILL_MD('An old copy.'), 'scripts/run.py': 'print(0)\n' },
    ),
  )

  const moved = await published(
    await publish({
      source: 'github:acme/skills/skills/notes',
      skill_id: local.id,
    }),
  )
  const again = await published(
    await publish({ source: 'github:acme/skills/skills/notes' }),
  )

  expect(moved).toMatchObject({
    id: local.id,
    version_number: 2,
    changed: true,
    source: { ref: null, commit: FIRST },
  })
  expect(again).toMatchObject({
    id: local.id,
    version_number: 2,
    version_id: moved.version_id,
    created: false,
    changed: false,
  })
  expect(rows('SELECT id FROM shareables')).toHaveLength(1)
  expect(versions(local.id)).toEqual([
    { number: 1, description: 'An old copy.', source_url: null },
    { number: 2, description: 'Takes notes.', source_url: treeUrl(FIRST) },
  ])
})

test('the hourly check publishes each new commit that changes the folder, under the follower, and nothing otherwise', async () => {
  const skill = await published(
    await publish({ source: 'github:acme/skills/skills/notes' }),
  )
  const checkAt = (iso: string) => followSkillSources(db, new Date(iso))

  pushCommit(SECOND, 'Takes better notes.')
  await checkAt('2030-01-01T00:00:00.000Z')
  repository.commits[THIRD] = repository.commits[SECOND]!.map((entry) =>
    entry.path === 'README.md' ? { ...entry, content: '# Changed\n' } : entry,
  )
  repository.head = THIRD
  repository.refs['refs/heads/main'] = THIRD
  await checkAt('2030-01-01T00:30:00.000Z')
  const beforeAnHour = rows('SELECT commit_sha, checked_at FROM skill_sources')
  await checkAt('2030-01-01T01:00:00.000Z')

  expect(versions(skill.id)).toEqual([
    { number: 1, description: 'Takes notes.', source_url: treeUrl(FIRST) },
    {
      number: 2,
      description: 'Takes better notes.',
      source_url: treeUrl(SECOND),
    },
  ])
  expect(beforeAnHour).toEqual([
    { commit_sha: SECOND, checked_at: '2030-01-01T00:00:00.000Z' },
  ])
  expect(
    rows('SELECT commit_sha, checked_at, problem FROM skill_sources'),
  ).toEqual([
    {
      commit_sha: THIRD,
      checked_at: '2030-01-01T01:00:00.000Z',
      problem: null,
    },
  ])
})

test('a skill pinned to a tag stays on it while the branch moves', async () => {
  const skill = await published(
    await publish({ source: 'github:acme/skills/skills/notes@v1' }),
  )
  pushCommit(SECOND, 'Takes better notes.')

  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

  expect(versions(skill.id)).toHaveLength(1)
})

test('a check that cannot publish the new commit keeps the skill as it was and records why', async () => {
  const skill = await published(
    await publish({ source: 'github:acme/skills/skills/notes' }),
  )
  pushCommit(SECOND, 'unused')
  repository.commits[SECOND] = [
    { path: 'skills/notes/SKILL.md', content: '# No frontmatter\n' },
  ]

  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

  expect(versions(skill.id)).toHaveLength(1)
  expect(rows('SELECT commit_sha, problem FROM skill_sources')).toEqual([
    {
      commit_sha: FIRST,
      problem:
        "The new commit's SKILL.md is not a valid skill: it must start with YAML frontmatter between --- lines",
    },
  ])
})

test('publishing a changed folder from the machine stops the following; the same folder does not', async () => {
  const skill = await published(
    await publish({ source: 'github:acme/skills/skills/notes' }),
  )
  const sameFolder = {
    'SKILL.md': SKILL_MD('Takes notes.'),
    'scripts/run.py': 'print(1)\n',
  }

  const same = await published(
    await publish({ skill_id: skill.id }, sameFolder),
  )
  const forked = await published(
    await publish(
      { skill_id: skill.id },
      { ...sameFolder, 'scripts/run.py': 'print(2)\n' },
    ),
  )

  expect(same).toMatchObject({ changed: false, stopped_following: false })
  expect(forked).toMatchObject({
    version_number: 2,
    changed: true,
    stopped_following: true,
    source: null,
  })
  expect(rows('SELECT * FROM skill_sources')).toEqual([])
})

test.each([
  [
    'not a GitHub folder',
    { source: 'acme/skills' },
    400,
    'skill-source-invalid',
    /github:owner\/repo\/path/,
  ],
  [
    'a ref the repository lacks',
    { source: 'github:acme/skills/skills/notes@v9' },
    400,
    'skill-source-invalid',
    /no branch, tag, or commit/,
  ],
  [
    'a folder with no files',
    { source: 'github:acme/skills/skills/missing' },
    400,
    'skill-source-invalid',
    /no files in that folder/,
  ],
  [
    'a repository GitHub does not serve',
    { source: 'github:acme/private' },
    422,
    'skill-source-unavailable',
    /public repositories only/,
  ],
] as const)(
  'refuses %s and writes nothing',
  async (_case, fields, status, code, message) => {
    const response = await publish(fields)

    expect(response.status).toBe(status)
    const body = ApiErrorResponseSchema.parse(await response.json())
    expect(body.error.code).toBe(code)
    expect(body.error.message).toMatch(message)
    expect(rows('SELECT id FROM shareables')).toEqual([])
  },
)

test('refuses a source sent with files', async () => {
  const response = await publish(
    { source: 'github:acme/skills/skills/notes' },
    { 'SKILL.md': SKILL_MD('x') },
  )
  expect(response.status).toBe(400)
})
