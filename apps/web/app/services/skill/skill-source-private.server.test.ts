import type { DatabaseSync } from 'node:sqlite'
import { SkillPublishResponseSchema } from '@artifactshare/contract'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { hmacSha256 } from '~/lib/hmac'
import { sessionUser } from '~/test/auth-fixtures'
import {
  fakeGitHub,
  type FakeGitHubRepository,
  type FakeInstallation,
} from '~/test/github-fixtures'
import { r2OnMemory } from '~/test/r2-on-memory'
import { loaderArgs, routeContext } from '~/test/route-args'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'

async function privateKeyPem() {
  const pair = await crypto.subtle.generateKey(
    {
      name: 'RSASSA-PKCS1-v1_5',
      modulusLength: 2048,
      publicExponent: new Uint8Array([1, 0, 1]),
      hash: 'SHA-256',
    },
    true,
    ['sign', 'verify'],
  )
  const der = new Uint8Array(
    await crypto.subtle.exportKey('pkcs8', pair.privateKey),
  )
  const lines = btoa(String.fromCharCode(...der))
    .match(/.{1,64}/g)!
    .join('\n')
  return `-----BEGIN PRIVATE KEY-----\n${lines}\n-----END PRIVATE KEY-----\n`
}

const PEM = await privateKeyPem()
const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const state = vi.hoisted(() => ({
  devFlags: 'skills,github-app',
  bucket: null as R2Bucket | null,
  app: {} as Record<string, string>,
}))
vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  return {
    env: new Proxy(
      {
        BETTER_AUTH_URL: 'https://example.com',
        APP_ENV: 'development',
        DB: createD1MockFromSqliteRef(sqliteRef),
        get DEV_FLAGS() {
          return state.devFlags
        },
        get BUCKET() {
          return state.bucket
        },
      } as Record<string, unknown>,
      {
        get: (target, key: string) =>
          key in target ? target[key] : state.app[key],
      },
    ),
  }
})
import { action } from '~/routes/api.cli.skills'
import { action as changeSource } from '~/routes/api.cli.skills.$id'
import { action as webhook } from '~/routes/api.github.webhook'
import { loader as repositoriesLoader } from '~/routes/api.skills.github-repositories'
import { loadAuditEventsPage } from '~/modules/membership'
import { followSkillSources } from './skill-source.server'
import { forgetInstallationToken } from '~/services/github-app/github-app.server'

const AT = '2026-01-01T00:00:00.000Z'
const owner = sessionUser({ selfUploadEnabled: true, hd: 'example.com' })
const FIRST = '1'.repeat(40)
const SECOND = '2'.repeat(40)
const OURS = 11
const SUSPENDED = 13
const OTHER_WORKSPACE = 22
const TOKENS = {
  [OURS]: 'ghs_ours',
  [SUSPENDED]: 'ghs_suspended',
  [OTHER_WORKSPACE]: 'ghs_other_workspace',
}
const SKILL_MD = (description: string) =>
  `---\nname: notes\ndescription: ${description}\n---\n# Notes\n`

let db: Kysely<DB>
let secret: FakeGitHubRepository
let open: FakeGitHubRepository
let installations: Record<number, FakeInstallation>
let github: ReturnType<typeof fakeGitHub>

function commitOf(description: string) {
  return [{ path: 'skills/notes/SKILL.md', content: SKILL_MD(description) }]
}

function useGitHub() {
  github = fakeGitHub(
    { 'Acme/secret': secret, 'acme/open': open },
    installations,
  )
  vi.stubGlobal('fetch', github.fetcher)
}

beforeEach(() => {
  const created = createMigratedInMemoryDb()
  sqliteRef.current = created.sqlite
  db = created.db
  state.devFlags = 'skills,github-app'
  state.bucket = r2OnMemory()
  state.app = {
    GITHUB_APP_ID: '123',
    GITHUB_APP_SLUG: 'example-app',
    GITHUB_APP_PRIVATE_KEY: PEM,
    GITHUB_APP_CLIENT_ID: 'Iv1.client',
    GITHUB_APP_CLIENT_SECRET: 'client-secret',
    GITHUB_APP_WEBHOOK_SECRET: 'webhook-secret',
  }
  secret = {
    head: FIRST,
    refs: { 'refs/heads/main': FIRST },
    commits: { [FIRST]: commitOf('Private notes.') },
    readableWith: Object.values(TOKENS),
  }
  open = {
    head: FIRST,
    refs: { 'refs/heads/main': FIRST },
    commits: { [FIRST]: commitOf('Open notes.') },
  }
  installations = Object.fromEntries(
    Object.entries(TOKENS).map(([id, token]) => [id, { token }]),
  )
  useGitHub()
  created.sqlite.exec(`
    INSERT INTO workspaces (id, hd, name, created_at)
      VALUES ('ws1', 'example.com', 'Workspace', '${AT}'),
             ('ws2', 'other.example', 'Other', '${AT}');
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
    INSERT INTO github_installations (
      installation_id, account_login, account_type, workspace_id, linked_at,
      suspended_at
    ) VALUES
      (${SUSPENDED}, 'acme', 'Organization', 'ws1', '2025-01-01T00:00:00.000Z', '${AT}'),
      (${OTHER_WORKSPACE}, 'acme', 'Organization', 'ws2', '2025-01-02T00:00:00.000Z', NULL);
  `)
})

afterEach(() => {
  for (const id of Object.keys(TOKENS)) forgetInstallationToken(Number(id))
  vi.unstubAllGlobals()
  sqliteRef.current?.close()
  sqliteRef.current = null
})

function linkOurs() {
  sqliteRef.current!.exec(`
    INSERT INTO github_installations (
      installation_id, account_login, account_type, workspace_id, linked_at
    ) VALUES (${OURS}, 'ACME', 'Organization', 'ws1', '${AT}');
  `)
}

function publish(source: string, follow?: 'pin') {
  const form = new FormData()
  form.append('source', source)
  if (follow) form.append('follow', follow)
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

async function refusal(response: Response) {
  return {
    status: response.status,
    body: (await response.json()) as {
      error: { code: string; message: string }
    },
  }
}

function rows(query: string) {
  return sqliteRef.current!.prepare(query).all()
}

function tokenRequests() {
  return github.calls
    .map((call) => /\/app\/installations\/(\d+)\//u.exec(call.url)?.[1])
    .filter(Boolean)
    .map(Number)
}

function authorizations() {
  return github.calls
    .filter((call) => !call.url.includes('/access_tokens'))
    .map((call) => [new URL(call.url).host, call.authorization])
}

function pushCommit(sha: string, description: string) {
  secret.commits[sha] = commitOf(description)
  secret.head = sha
  secret.refs['refs/heads/main'] = sha
}

test('adds a private repository through the workspace installation for its owner and remembers it', async () => {
  linkOurs()

  const skill = await published(
    await publish('https://github.com/Acme/secret/tree/main/skills/notes'),
  )

  expect(skill).toMatchObject({ name: 'notes', version_number: 1 })
  expect(rows('SELECT installation_id FROM skill_sources')).toEqual([
    { installation_id: OURS },
  ])
  expect(tokenRequests()).toEqual([OURS])
  expect(authorizations()).toEqual([
    ['github.com', null],
    ['github.com', `Basic ${btoa(`x-access-token:${TOKENS[OURS]}`)}`],
    ['api.github.com', `Bearer ${TOKENS[OURS]}`],
    ['codeload.github.com', null],
  ])
})

test('a public repository is read anonymously even when the workspace has an installation for its owner', async () => {
  linkOurs()

  await published(await publish('github:acme/open/skills/notes'))
  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

  expect(rows('SELECT installation_id, problem FROM skill_sources')).toEqual([
    { installation_id: null, problem: null },
  ])
  expect(tokenRequests()).toEqual([])
  expect(github.calls.length).toBeGreaterThan(0)
  expect(github.calls.every((call) => call.authorization === null)).toBe(true)
})

test("never reads through another workspace's installation, even for the same owner", async () => {
  const refused = await refusal(
    await publish('github:Acme/secret/skills/notes'),
  )

  expect(refused).toMatchObject({
    status: 422,
    body: { error: { code: 'skill-source-unavailable' } },
  })
  expect(tokenRequests()).toEqual([])
  expect(rows('SELECT * FROM skill_sources')).toEqual([])

  linkOurs()
  await published(await publish('github:Acme/secret/skills/notes'))
  expect(tokenRequests()).toEqual([OURS])
})

test('skips a suspended installation', async () => {
  const refused = await refusal(
    await publish('github:Acme/secret/skills/notes'),
  )

  expect(refused.status).toBe(422)
  expect(tokenRequests()).not.toContain(SUSPENDED)
})

test('without the github-app flag, a private repository stays unavailable and no token is asked for', async () => {
  linkOurs()
  state.devFlags = 'skills'

  const refused = await refusal(
    await publish('github:Acme/secret/skills/notes'),
  )

  expect(refused.status).toBe(422)
  expect(refused.body.error.message).toContain('public repositories only')
  expect(tokenRequests()).toEqual([])
})

test('the hourly check reads through the stored installation and publishes under the owner', async () => {
  linkOurs()
  const skill = await published(
    await publish('github:Acme/secret/skills/notes'),
  )
  pushCommit(SECOND, 'Better private notes.')
  github.calls.length = 0

  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

  expect(
    rows('SELECT commit_sha, problem, installation_id FROM skill_sources'),
  ).toEqual([{ commit_sha: SECOND, problem: null, installation_id: OURS }])
  expect(authorizations()[0]).toEqual([
    'github.com',
    `Basic ${btoa(`x-access-token:${TOKENS[OURS]}`)}`,
  ])
  const { events } = await loadAuditEventsPage(db, 'ws1', 1)
  expect(
    events
      .filter((event) => event.action === 'skill.version.publish')
      .map((event) => [
        event.detail.skillVersion,
        event.detail.skillSource,
        event.actor?.id,
      ])
      .sort(),
  ).toEqual([
    [1, 'github', 'u1'],
    [2, 'follow', 'u1'],
  ])
  expect(skill.id).toBeTruthy()
})

test('an unlinked installation is reported as a GitHub App problem and the check backs off', async () => {
  linkOurs()
  await published(await publish('github:Acme/secret/skills/notes'))
  pushCommit(SECOND, 'Better private notes.')
  sqliteRef.current!.exec(
    `DELETE FROM github_installations WHERE installation_id = ${OURS}`,
  )

  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

  expect(
    rows(
      'SELECT commit_sha, problem, failures, next_check_at, installation_id FROM skill_sources',
    ),
  ).toEqual([
    {
      commit_sha: FIRST,
      problem: 'github-app-unavailable',
      failures: 1,
      next_check_at: '2030-01-01T02:00:00.000Z',
      installation_id: null,
    },
  ])
  expect(tokenRequests()).not.toContain(OTHER_WORKSPACE)
})

test('a suspended stored installation is reported without asking GitHub for a token', async () => {
  linkOurs()
  await published(await publish('github:Acme/secret/skills/notes'))
  sqliteRef.current!.exec(
    `UPDATE github_installations SET suspended_at = '${AT}' WHERE installation_id = ${OURS}`,
  )
  github.calls.length = 0

  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

  expect(rows('SELECT problem, installation_id FROM skill_sources')).toEqual([
    { problem: 'github-app-unavailable', installation_id: OURS },
  ])
  expect(tokenRequests()).toEqual([])
  expect(authorizations()).toEqual([['github.com', null]])
})

test('a repository made public keeps updating after its installation stops reading it', async () => {
  linkOurs()
  await published(await publish('github:Acme/secret/skills/notes'))
  pushCommit(SECOND, 'Better private notes.')
  delete secret.readableWith
  sqliteRef.current!.exec(
    `UPDATE github_installations SET suspended_at = '${AT}' WHERE installation_id = ${OURS}`,
  )

  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

  expect(
    rows('SELECT commit_sha, problem, installation_id FROM skill_sources'),
  ).toEqual([{ commit_sha: SECOND, problem: null, installation_id: null }])
})

test('GitHub refusing the installation token is reported as a GitHub App problem', async () => {
  linkOurs()
  await published(await publish('github:Acme/secret/skills/notes'))
  installations[OURS] = { status: 401 }
  useGitHub()

  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

  expect(rows('SELECT problem, failures FROM skill_sources')).toEqual([
    { problem: 'github-app-unavailable', failures: 1 },
  ])
  expect(tokenRequests()).toEqual([OURS])
})

test('GitHub no longer serving the repository to the installation is reported as a GitHub App problem', async () => {
  linkOurs()
  await published(await publish('github:Acme/secret/skills/notes'))
  secret.readableWith = []

  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

  expect(rows('SELECT problem FROM skill_sources')).toEqual([
    { problem: 'github-app-unavailable' },
  ])
})

test('a repository given back to the installation is read with a fresh token, not the refused one', async () => {
  const HOUR = 60 * 60 * 1000
  installations[OURS] = { token: TOKENS[OURS], expiresInMs: HOUR }
  linkOurs()
  await published(await publish('github:Acme/secret/skills/notes'))
  pushCommit(SECOND, 'Better private notes.')
  secret.readableWith = []
  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

  installations[OURS] = { token: 'ghs_fresh', expiresInMs: HOUR }
  secret.readableWith = ['ghs_fresh']
  await followSkillSources(db, new Date('2030-02-01T00:00:00.000Z'))

  expect(rows('SELECT commit_sha, problem FROM skill_sources')).toEqual([
    { commit_sha: SECOND, problem: null },
  ])
})

test("a stored installation of another workspace is never used, and the check finds the workspace's own", async () => {
  linkOurs()
  await published(await publish('github:Acme/secret/skills/notes'))
  pushCommit(SECOND, 'Better private notes.')
  sqliteRef.current!.exec(
    `UPDATE skill_sources SET installation_id = ${OTHER_WORKSPACE}`,
  )
  github.calls.length = 0

  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))

  expect(
    rows('SELECT commit_sha, problem, installation_id FROM skill_sources'),
  ).toEqual([{ commit_sha: SECOND, problem: null, installation_id: OURS }])
  expect(tokenRequests()).toEqual([OURS])
})

function servesRepositories(byToken: Record<string, number>) {
  const pages: string[] = []
  const inner = github.fetcher
  vi.stubGlobal('fetch', (async (
    input: RequestInfo | URL,
    init?: RequestInit,
  ) => {
    const url = new URL(String(input))
    if (url.pathname !== '/installation/repositories')
      return await inner(input, init)
    const token = new Headers(init?.headers)
      .get('authorization')
      ?.replace('Bearer ', '')
    const count = byToken[token ?? ''] ?? 0
    const page = Number(url.searchParams.get('page'))
    const perPage = Number(url.searchParams.get('per_page'))
    pages.push(`${token}:${page}`)
    const names = Array.from(
      { length: count },
      (_, index) => `acme/repo-${String(index).padStart(3, '0')}`,
    ).slice((page - 1) * perPage, page * perPage)
    return Response.json({
      total_count: count,
      repositories: names.map((full_name) => ({ full_name })),
    })
  }) as typeof fetch)
  return pages
}

async function suggestions(user = owner) {
  try {
    const response = await repositoriesLoader(
      loaderArgs({
        user,
        url: 'https://artifactshare.test/api/skills/github-repositories',
      }) as never,
    )
    return {
      status: response.status,
      body: (await response.json()) as { repositories: string[] },
    }
  } catch (error) {
    if (error instanceof Response) return { status: error.status, body: null }
    throw error
  }
}

test("suggests the repositories the workspace's installations can read, page by page up to a cap", async () => {
  linkOurs()
  const pages = servesRepositories({
    [TOKENS[OURS]]: 450,
    [TOKENS[SUSPENDED]]: 5,
    [TOKENS[OTHER_WORKSPACE]]: 5,
  })

  const answer = await suggestions()

  expect(answer.status).toBe(200)
  expect(answer.body?.repositories).toHaveLength(300)
  expect(answer.body?.repositories.slice(0, 2)).toEqual([
    'acme/repo-000',
    'acme/repo-001',
  ])
  expect(pages).toEqual([
    `${TOKENS[OURS]}:1`,
    `${TOKENS[OURS]}:2`,
    `${TOKENS[OURS]}:3`,
  ])
  expect(tokenRequests()).toEqual([OURS])
})

test('stops paging when GitHub returns a short page', async () => {
  linkOurs()
  const pages = servesRepositories({ [TOKENS[OURS]]: 120 })

  const answer = await suggestions()

  expect(answer.body?.repositories).toHaveLength(120)
  expect(pages).toEqual([`${TOKENS[OURS]}:1`, `${TOKENS[OURS]}:2`])
})

test('suggests nothing, and asks GitHub nothing, when the workspace does not have the GitHub App', async () => {
  linkOurs()
  state.devFlags = 'skills'
  const pages = servesRepositories({ [TOKENS[OURS]]: 5 })

  const answer = await suggestions()

  expect(answer).toEqual({ status: 200, body: { repositories: [] } })
  expect(pages).toEqual([])
  expect(github.calls).toEqual([])
})

test('refuses suggestions to someone who cannot post skills, and outside the skills flag', async () => {
  linkOurs()
  const pages = servesRepositories({ [TOKENS[OURS]]: 5 })

  const cannotPost = await suggestions(
    sessionUser({ selfUploadEnabled: false, hd: 'example.com' }),
  )
  state.devFlags = 'github-app'
  const noSkills = await suggestions()

  expect(cannotPost.status).toBe(403)
  expect(noSkills.status).toBe(404)
  expect(pages).toEqual([])
  state.devFlags = 'skills,github-app'
  expect((await suggestions()).status).toBe(200)
})

test('updating a pinned private skill to the newer commit reads it through the stored installation', async () => {
  linkOurs()
  const skill = await published(
    await publish('github:Acme/secret/skills/notes', 'pin'),
  )
  pushCommit(SECOND, 'Better private notes.')
  await followSkillSources(db, new Date('2030-01-01T00:00:00.000Z'))
  github.calls.length = 0

  const updated = await changeSource({
    request: new Request(
      `https://artifactshare.test/api/cli/skills/${skill.id}`,
      { method: 'POST', body: JSON.stringify({ update: 'newer-commit' }) },
    ),
    context: routeContext({ user: owner, authSource: 'bearer' }),
    params: { id: skill.id },
  } as never)

  expect(await updated.json()).toEqual({ version_number: 2, commit: SECOND })
  expect(authorizations()).toEqual([
    ['api.github.com', `Bearer ${TOKENS[OURS]}`],
    ['codeload.github.com', null],
  ])
})

async function deliverPush(ref: string) {
  const body = JSON.stringify({
    ref,
    deleted: false,
    repository: { full_name: 'Acme/secret', default_branch: 'main' },
    installation: { id: OURS },
  })
  const digest = new Uint8Array(await hmacSha256('webhook-secret', body))
  const response = await webhook({
    request: new Request('https://artifactshare.test/api/github/webhook', {
      method: 'POST',
      headers: {
        'x-github-event': 'push',
        'x-hub-signature-256': `sha256=${Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('')}`,
      },
      body,
    }),
  } as never)
  return (await response.json()) as { outcome: string }
}

test('a push to the followed branch publishes the new commit at the next scheduled run, not an hour later', async () => {
  linkOurs()
  await published(await publish('github:Acme/secret/skills/notes'))
  pushCommit(SECOND, 'Better private notes.')
  const commit = () => rows('SELECT commit_sha FROM skill_sources')

  await followSkillSources(db, new Date())
  expect(commit()).toEqual([{ commit_sha: FIRST }])

  expect(await deliverPush('refs/heads/main')).toEqual({
    outcome: 'checks-due',
  })
  await followSkillSources(db, new Date())

  expect(commit()).toEqual([{ commit_sha: SECOND }])
})
