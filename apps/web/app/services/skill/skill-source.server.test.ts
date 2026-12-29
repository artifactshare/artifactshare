import type { DatabaseSync } from 'node:sqlite'
import {
  ApiErrorResponseSchema,
  SkillPublishResponseSchema,
} from '@artifactshare/contract'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { sessionUser } from '~/test/auth-fixtures'
import { fakeGitHub, type FakeGitHubRepository } from '~/test/github-fixtures'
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
import { action } from '~/routes/api.cli.skills'
import { loadAuditEventsPage } from '~/modules/membership'
import { action as changeSource } from '~/routes/api.cli.skills.$id'
import { followSkillSources, ROLLBACK_RULE } from './skill-source.server'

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

async function publishLog() {
  const { events } = await loadAuditEventsPage(db, 'ws1', 1)
  return events
    .filter((event) => event.action === 'skill.version.publish')
    .map((event) => ({
      version: event.detail.skillVersion,
      source: event.detail.skillSource,
      actor: event.actor?.id,
    }))
    .sort((a, b) => (a.version ?? 0) - (b.version ?? 0))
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
  expect(await publishLog()).toEqual([
    { version: 1, source: 'github', actor: 'u1' },
  ])
  expect(
    rows(
      'SELECT repository, path, ref, commit_sha, problem FROM skill_sources',
    ),
  ).toEqual([
    {
      repository: 'acme/skills',
      path: 'skills/notes',
      ref: 'main',
      commit_sha: FIRST,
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
  expect(await publishLog()).toEqual([
    { version: 1, source: 'folder', actor: 'u1' },
    { version: 2, source: 'to', actor: 'u1' },
  ])
})

test('the hourly check publishes each new commit that changes the folder, under the owner, and nothing otherwise', async () => {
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
  expect(await publishLog()).toEqual([
    { version: 1, source: 'github', actor: 'u1' },
    { version: 2, source: 'follow', actor: 'u1' },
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
  expect(await publishLog()).toHaveLength(1)
  expect(rows('SELECT commit_sha, problem FROM skill_sources')).toEqual([
    {
      commit_sha: FIRST,
      problem: 'invalid-skill',
    },
  ])
})

test('GitHub turning a check away retries quietly, and says so only once it keeps happening', async () => {
  await published(await publish({ source: 'github:acme/skills/skills/notes' }))
  pushCommit(SECOND, 'Takes better notes.')
  const github = fakeGitHub({ 'acme/skills': repository })
  let busy = true
  vi.stubGlobal('fetch', (async (input: RequestInfo | URL) =>
    busy
      ? new Response('Too many requests', { status: 429 })
      : await github.fetcher(input)) as typeof fetch)
  const problems: unknown[] = []
  for (const at of [
    '2030-01-01T00:00:00.000Z',
    '2030-01-02T00:00:00.000Z',
    '2030-01-03T00:00:00.000Z',
  ]) {
    await followSkillSources(db, new Date(at))
    problems.push(rows('SELECT problem FROM skill_sources')[0])
  }
  busy = false
  await followSkillSources(db, new Date('2030-01-04T00:00:00.000Z'))

  expect(problems).toEqual([
    { problem: null },
    { problem: null },
    { problem: 'github-unreachable' },
  ])
  expect(
    rows('SELECT commit_sha, problem, failures FROM skill_sources'),
  ).toEqual([{ commit_sha: SECOND, problem: null, failures: 0 }])
})

test('a repository GitHub stops serving is reported at the first check', async () => {
  await published(await publish({ source: 'github:acme/skills/skills/notes' }))
  vi.stubGlobal('fetch', fakeGitHub({}).fetcher)

  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

  expect(rows('SELECT problem FROM skill_sources')).toEqual([
    { problem: 'repository-unavailable' },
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

function pushScriptChange(sha: string, script: string) {
  repository.commits[sha] = commitOf('Takes notes.', script)
  repository.head = sha
  repository.refs['refs/heads/main'] = sha
}

function source() {
  return rows(
    'SELECT commit_sha, failures, next_check_at, problem, rolled_back_commit, followed_version_id FROM skill_sources',
  )[0] as Record<string, unknown>
}

function currentVersionId(skillId: string) {
  return (
    rows(
      'SELECT current_version_id FROM shareables WHERE id = ?',
      skillId,
    )[0] as {
      current_version_id: string
    }
  ).current_version_id
}

function recordRuns(versionId: string, outcomes: Array<'ok' | 'failed'>) {
  const insert = sqliteRef.current!.prepare(
    `INSERT INTO skill_runs (id, workspace_id, user_id, skill_shareable_id, version_id, script_path, status, exit_code, wall_ms, billed_lite_seconds, started_at)
     VALUES (?, 'ws1', 'u1', 'skill', ?, '/scripts/run.py', 'completed', ?, 10, 1, ?)`,
  )
  outcomes.forEach((outcome, index) =>
    insert.run(
      `${versionId}-${index}`,
      versionId,
      outcome === 'ok' ? 0 : 1,
      `2030-01-01T00:${String(index).padStart(2, '0')}:00.000Z`,
    ),
  )
}

test('a new commit that changes a script becomes a new version like any other commit', async () => {
  const skill = await published(
    await publish({ source: 'github:acme/skills/skills/notes' }),
  )
  pushScriptChange(SECOND, 'print(2)\n')

  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

  expect(versions(skill.id)).toEqual([
    expect.objectContaining({ number: 1, source_url: treeUrl(FIRST) }),
    expect.objectContaining({ number: 2, source_url: treeUrl(SECOND) }),
  ])
  expect(source()).toMatchObject({ commit_sha: SECOND, problem: null })
})

test('checks that keep failing wait longer each time, up to a day, and one good check goes back to hourly', async () => {
  await published(await publish({ source: 'github:acme/skills/skills/notes' }))
  const waits: number[] = []
  let at = Date.parse('2030-01-01T00:00:00.000Z')
  pushCommit(THIRD, 'unused')
  repository.commits[THIRD] = [{ path: 'README.md', content: '# Moved\n' }]
  for (let check = 0; check < 7; check += 1) {
    await followSkillSources(db, new Date(at))
    const next = Date.parse(source().next_check_at as string)
    waits.push((next - at) / 3_600_000)
    at = next
  }
  repository.head = FIRST
  repository.refs['refs/heads/main'] = FIRST
  await followSkillSources(db, new Date(at))

  expect(waits).toEqual([2, 4, 8, 16, 24, 24, 24])
  expect(source()).toMatchObject({
    failures: 0,
    problem: null,
    next_check_at: new Date(at + 3_600_000).toISOString(),
  })
})

test('a followed version whose scripts fail far more often than the version before it is replaced by that version, until a newer commit comes', async () => {
  const skill = await published(
    await publish({ source: 'github:acme/skills/skills/notes' }),
  )
  const first = currentVersionId(skill.id)
  repository.commits[SECOND] = commitOf('Takes worse notes.')
  repository.head = SECOND
  repository.refs['refs/heads/main'] = SECOND
  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))
  const second = currentVersionId(skill.id)
  recordRuns(first, ['ok', 'ok', 'ok', 'ok', 'failed'])
  recordRuns(second, Array(ROLLBACK_RULE.newRuns - 1).fill('failed'))
  await followSkillSources(db, new Date('2030-01-01T00:10:00.000Z'))
  const beforeEnoughRuns = versions(skill.id).length
  sqliteRef
    .current!.prepare(
      `INSERT INTO skill_runs (id, workspace_id, user_id, skill_shareable_id, version_id, script_path, status, exit_code, wall_ms, billed_lite_seconds, started_at)
     VALUES ('last', 'ws1', 'u1', 'skill', ?, '/scripts/run.py', 'timeout', 124, 10, 1, '2030-01-01T00:20:00.000Z')`,
    )
    .run(second)

  await followSkillSources(db, new Date('2030-01-01T00:30:00.000Z'))
  await followSkillSources(db, new Date('2030-01-01T02:00:00.000Z'))
  const afterTheSameCommit = versions(skill.id).length
  pushCommit(THIRD, 'Takes notes again.')
  await followSkillSources(db, new Date('2030-01-01T04:00:00.000Z'))

  expect(beforeEnoughRuns).toBe(2)
  expect(afterTheSameCommit).toBe(3)
  expect(versions(skill.id)).toEqual([
    { number: 1, description: 'Takes notes.', source_url: treeUrl(FIRST) },
    {
      number: 2,
      description: 'Takes worse notes.',
      source_url: treeUrl(SECOND),
    },
    { number: 3, description: 'Takes notes.', source_url: treeUrl(FIRST) },
    {
      number: 4,
      description: 'Takes notes again.',
      source_url: treeUrl(THIRD),
    },
  ])
  expect(await publishLog()).toEqual([
    { version: 1, source: 'github', actor: 'u1' },
    { version: 2, source: 'follow', actor: 'u1' },
    { version: 3, source: 'rollback', actor: 'u1' },
    { version: 4, source: 'follow', actor: 'u1' },
  ])
  expect(source()).toMatchObject({
    commit_sha: THIRD,
    rolled_back_commit: null,
  })
})

test('a followed version that fails about as often as the one before it stays, and is no longer watched after a week', async () => {
  const skill = await published(
    await publish({ source: 'github:acme/skills/skills/notes' }),
  )
  const first = currentVersionId(skill.id)
  pushCommit(SECOND, 'Takes better notes.')
  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))
  const second = currentVersionId(skill.id)
  recordRuns(first, ['failed', 'failed', 'ok', 'failed', 'ok'])
  recordRuns(second, ['failed', 'failed', 'failed', 'ok', 'failed'])

  await followSkillSources(db, new Date('2030-01-02T00:00:00.000Z'))
  const watchedAfterADay = source().followed_version_id
  await followSkillSources(db, new Date('2030-01-08T00:00:00.000Z'))

  expect(versions(skill.id)).toHaveLength(2)
  expect(watchedAfterADay).toBe(second)
  expect(source().followed_version_id).toBeNull()
})

function postChange(skillId: string, body: unknown) {
  return changeSource({
    request: new Request(
      `https://artifactshare.test/api/cli/skills/${skillId}`,
      {
        method: 'POST',
        body: JSON.stringify(body),
      },
    ),
    context: routeContext({ user: owner, authSource: 'bearer' }),
    params: { id: skillId },
  } as never)
}

test('a pinned skill records a newer commit instead of publishing it, and updating publishes it and stays pinned', async () => {
  const skill = await published(
    await publish({ source: 'github:acme/skills/skills/notes', follow: 'pin' }),
  )

  pushCommit(SECOND, 'Takes better notes.')
  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))
  const waiting = rows(
    'SELECT follows, commit_sha, newer_commit FROM skill_sources',
  )
  const updated = await postChange(skill.id, { update: 'newer-commit' })

  expect(skill.source?.follows).toBe(false)
  expect(waiting).toEqual([
    { follows: 0, commit_sha: FIRST, newer_commit: SECOND },
  ])
  expect(await updated.json()).toEqual({ version_number: 2, commit: SECOND })
  expect(
    versions(skill.id).map((row) => (row as { number: number }).number),
  ).toEqual([1, 2])
  expect(
    rows('SELECT follows, commit_sha, newer_commit FROM skill_sources'),
  ).toEqual([{ follows: 0, commit_sha: SECOND, newer_commit: null }])
  expect(await publishLog()).toEqual([
    { version: 1, source: 'github', actor: 'u1' },
    { version: 2, source: 'follow', actor: 'u1' },
  ])
})

test('the workspace setting decides whether a new GitHub skill follows, publishing again keeps the choice, and the skill page switches it', async () => {
  sqliteRef
    .current!.prepare(
      `INSERT INTO workspace_skill_settings (workspace_id, follow_sources, updated_at) VALUES ('ws1', 0, ?)`,
    )
    .run(AT)
  const pinned = await published(
    await publish({ source: 'github:acme/skills/skills/notes' }),
  )
  const followed = await published(
    await publish({
      source: 'github:acme/skills/skills/notes',
      follow: 'follow',
    }),
  )
  const again = await published(
    await publish({ source: 'github:acme/skills/skills/notes' }),
  )
  const switched = await postChange(pinned.id, { follows: false })

  expect(pinned.source?.follows).toBe(false)
  expect(followed.source?.follows).toBe(true)
  expect(again.source?.follows).toBe(true)
  expect(await switched.json()).toEqual({ follows: false })
  expect(rows('SELECT follows FROM skill_sources')).toEqual([{ follows: 0 }])
})

test('follow is refused for a skill published from files', async () => {
  const response = await publish(
    { follow: 'pin' },
    { 'SKILL.md': SKILL_MD('Takes notes.') },
  )

  expect(response.status).toBe(400)
})
