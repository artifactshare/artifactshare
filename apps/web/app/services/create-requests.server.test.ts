import type { DatabaseSync } from 'node:sqlite'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { computeTextSha256Hex } from '~/lib/sha256'
import { seedUser, seedWorkspace } from '~/test/db-seed-fixture'
import {
  createD1BatchDbMock,
  createD1BatchFixture,
  type D1BatchSqliteRef,
} from '~/test/d1-batch-mock'
import type { DB } from '~/types/db'
import { createApiTokenOnce, revokeApiToken } from './api-tokens.server'
import { cleanupExpiredCreateRequests } from './create-requests.server'

const sqliteRef = vi.hoisted((): D1BatchSqliteRef => ({
  current: null,
  beforeNextBatch: null,
}))

vi.mock('cloudflare:workers', () => ({
  env: { DB: createD1BatchDbMock({ sqlite: sqliteRef }) },
  waitUntil: () => {},
}))

const { createProjectContainer, archiveProjectContainer } =
  await import('~/modules/organize')
const { createWorkspaceBot, stopWorkspaceBot } =
  await import('~/modules/membership')

const KEY = '4f9a7c2e-1b3d-4e5f-8a6b-7c8d9e0f1a2b'
const OTHER_KEY = '0b1c2d3e-4f5a-4b6c-9d7e-8f9a0b1c2d3e'
const LATER = '2099-01-01T00:00:00.000Z'
const ADMIN = { id: 'admin1', workspaceId: 'ws1' }
const OWNER = { id: 'admin1', email: 'admin1@example.com', emailVerified: true }

let sqlite: DatabaseSync
let db: Kysely<DB>

beforeEach(() => {
  const fixture = createD1BatchFixture({ sqlite: sqliteRef })
  sqlite = fixture.sqlite
  db = fixture.db
  sqliteRef.current = sqlite
  sqliteRef.beforeNextBatch = null
  seedWorkspace(sqlite)
  seedUser(sqlite, 'admin1')
  sqlite
    .prepare(
      `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
       VALUES ('ws1', 'admin1', 'owner', 'active', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
    )
    .run()
})

afterEach(async () => {
  sqliteRef.current = null
  await db.destroy()
})

function count(table: string, where = '1 = 1') {
  return (
    sqlite
      .prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`)
      .get() as { n: number }
  ).n
}

function expireRequests() {
  sqlite
    .prepare(
      `UPDATE create_requests SET expires_at = '2026-01-01T00:00:00.000Z'`,
    )
    .run()
}

async function claimKeyFirst(kind: string, resourceId: string, key = KEY) {
  sqlite
    .prepare(
      `INSERT INTO create_requests (id, user_id, kind, key_hash, resource_id, created_at, expires_at)
       VALUES ('competing', 'admin1', ?, ?, ?, '2026-12-13T00:00:00.000Z', ?)`,
    )
    .run(kind, await computeTextSha256Hex(key), resourceId, LATER)
}

function seedProject(id: string) {
  sqlite
    .prepare(
      `INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, archived_at, created_at, updated_at, base_visibility)
       VALUES (?, 'ws1', 'project', NULL, 'admin1', ?, NULL, '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z', 'workspace')`,
    )
    .run(id, `Project ${id}`)
}

describe('an API token created with a form key', () => {
  test('a retry with the same key finds the first token instead of issuing another', async () => {
    const first = await createApiTokenOnce(db, 'admin1', 'CI deploy', KEY)
    const retry = await createApiTokenOnce(db, 'admin1', 'CI deploy', KEY)

    expect(first.kind).toBe('created')
    expect(retry).toEqual({
      kind: 'already-created',
      id: first.id,
      name: 'CI deploy',
    })
    expect(retry).not.toHaveProperty('token')
    expect(count('api_tokens')).toBe(1)
    const stored = sqlite
      .prepare('SELECT key_hash, resource_id FROM create_requests')
      .all()
    expect(stored).toEqual([
      { key_hash: await computeTextSha256Hex(KEY), resource_id: first.id },
    ])
  })

  test('different keys and no key each issue their own token', async () => {
    await createApiTokenOnce(db, 'admin1', 'One', KEY)
    await createApiTokenOnce(db, 'admin1', 'Two', OTHER_KEY)
    await createApiTokenOnce(db, 'admin1', 'Three', undefined)
    await createApiTokenOnce(db, 'admin1', 'Four', undefined)

    expect(count('api_tokens')).toBe(4)
    expect(count('create_requests')).toBe(2)
  })

  test('an expired key or a revoked token lets the same key issue a new token', async () => {
    const first = await createApiTokenOnce(db, 'admin1', 'CI', KEY)
    expireRequests()
    const afterExpiry = await createApiTokenOnce(db, 'admin1', 'CI', KEY)
    expect(afterExpiry.kind).toBe('created')

    await revokeApiToken(db, 'admin1', afterExpiry.id)
    const afterRevoke = await createApiTokenOnce(db, 'admin1', 'CI', KEY)
    expect(afterRevoke.kind).toBe('created')

    expect(new Set([first.id, afterExpiry.id, afterRevoke.id]).size).toBe(3)
    expect(count('create_requests')).toBe(1)
  })

  test("another person's request with the same key value issues their own token", async () => {
    seedUser(sqlite, 'member1')
    const mine = await createApiTokenOnce(db, 'admin1', 'CI', KEY)
    const theirs = await createApiTokenOnce(db, 'member1', 'CI', KEY)

    expect(mine.kind).toBe('created')
    expect(theirs.kind).toBe('created')
    expect(theirs.id).not.toBe(mine.id)
    expect(count('api_tokens')).toBe(2)
    expect(count('create_requests')).toBe(2)
  })

  test('a request that loses the race to the same key rolls back its token and answers with the winner', async () => {
    sqliteRef.beforeNextBatch = async () => {
      sqlite
        .prepare(
          `INSERT INTO api_tokens (id, user_id, name, token_hash, created_at)
           VALUES ('winner', 'admin1', 'CI', 'hash-of-winner', '2026-12-13T00:00:00.000Z')`,
        )
        .run()
      await claimKeyFirst('token', 'winner')
    }

    expect(await createApiTokenOnce(db, 'admin1', 'CI', KEY)).toEqual({
      kind: 'already-created',
      id: 'winner',
      name: 'CI',
    })
    expect(sqlite.prepare('SELECT id FROM api_tokens').all()).toEqual([
      { id: 'winner' },
    ])
    expect(count('create_requests')).toBe(1)
  })
})

describe('a project created with a form key', () => {
  const input = {
    name: 'Roadmap',
    description: null,
    baseVisibility: 'workspace',
  } as const

  test('a retry with the same key finds the first project instead of a name conflict', async () => {
    const first = await createProjectContainer(db, 'ws1', 'admin1', {
      ...input,
      idempotencyKey: KEY,
    })
    const retry = await createProjectContainer(db, 'ws1', 'admin1', {
      ...input,
      idempotencyKey: KEY,
    })

    expect(first).toEqual({ kind: 'ok', id: expect.any(String) })
    expect(retry).toEqual({
      kind: 'already-created',
      id: first.kind === 'ok' ? first.id : '',
    })
    expect(count('artifact_containers', "kind = 'project'")).toBe(1)
    expect(count('project_members')).toBe(1)
  })

  test("another person's request with the same key value makes their own project", async () => {
    seedUser(sqlite, 'member1')
    const mine = await createProjectContainer(db, 'ws1', 'admin1', {
      ...input,
      idempotencyKey: KEY,
    })
    const theirs = await createProjectContainer(db, 'ws1', 'member1', {
      ...input,
      name: 'Roadmap 2',
      idempotencyKey: KEY,
    })

    expect(mine).toEqual({ kind: 'ok', id: expect.any(String) })
    expect(theirs).toEqual({ kind: 'ok', id: expect.any(String) })
    expect(theirs).not.toEqual(mine)
    expect(count('artifact_containers', "kind = 'project'")).toBe(2)
  })

  test('a project the person can no longer open is not reopened; the retry makes a new one', async () => {
    seedUser(sqlite, 'member1')
    sqlite
      .prepare(
        `INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at)
         VALUES ('ws1', 'member1', 'member', 'active', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run()
    const first = await createProjectContainer(db, 'ws1', 'member1', {
      ...input,
      idempotencyKey: KEY,
    })
    if (first.kind !== 'ok') throw new Error('expected a project')
    sqlite
      .prepare(
        `UPDATE artifact_containers SET created_by_id = 'admin1', base_visibility = 'private' WHERE id = ?`,
      )
      .run(first.id)

    const retry = await createProjectContainer(db, 'ws1', 'member1', {
      ...input,
      name: 'Roadmap again',
      idempotencyKey: KEY,
    })
    expect(retry).toEqual({ kind: 'ok', id: expect.any(String) })
    expect(retry).not.toEqual(first)
    expect(
      sqlite.prepare('SELECT resource_id FROM create_requests').all(),
    ).toEqual([{ resource_id: retry.kind === 'ok' ? retry.id : '' }])
  })

  test('without a key the retry is still a name conflict', async () => {
    await createProjectContainer(db, 'ws1', 'admin1', input)
    expect(await createProjectContainer(db, 'ws1', 'admin1', input)).toEqual({
      kind: 'project-name-conflict',
    })
  })

  test('an archived project frees the key for a new project', async () => {
    const first = await createProjectContainer(db, 'ws1', 'admin1', {
      ...input,
      idempotencyKey: KEY,
    })
    if (first.kind !== 'ok') throw new Error('expected a project')
    await archiveProjectContainer(db, 'ws1', first.id, OWNER)

    const again = await createProjectContainer(db, 'ws1', 'admin1', {
      ...input,
      idempotencyKey: KEY,
    })
    expect(again).toEqual({ kind: 'ok', id: expect.any(String) })
    expect(count('create_requests')).toBe(1)
  })

  test('a request that loses the race leaves no project or membership behind', async () => {
    seedProject('winner')
    sqliteRef.beforeNextBatch = () => claimKeyFirst('project', 'winner')

    expect(
      await createProjectContainer(db, 'ws1', 'admin1', {
        ...input,
        idempotencyKey: KEY,
      }),
    ).toEqual({ kind: 'already-created', id: 'winner' })
    expect(
      sqlite
        .prepare("SELECT id FROM artifact_containers WHERE kind = 'project'")
        .all(),
    ).toEqual([{ id: 'winner' }])
    expect(count('project_members')).toBe(0)
  })

  test('a request that finds the last slot taken by the same key answers with that project', async () => {
    for (const id of ['p1', 'p2', 'p3', 'p4']) seedProject(id)
    sqliteRef.beforeNextBatch = () => {
      seedProject('winner')
      return claimKeyFirst('project', 'winner')
    }

    expect(
      await createProjectContainer(db, 'ws1', 'admin1', {
        ...input,
        idempotencyKey: KEY,
      }),
    ).toEqual({ kind: 'already-created', id: 'winner' })
    expect(count('artifact_containers', "kind = 'project'")).toBe(5)
  })

  test('a project the limit refuses writes no key', async () => {
    for (const id of ['p1', 'p2', 'p3', 'p4', 'p5']) seedProject(id)
    expect(
      await createProjectContainer(db, 'ws1', 'admin1', {
        ...input,
        idempotencyKey: KEY,
      }),
    ).toMatchObject({ kind: 'project-limit-reached', limit: 5 })
    expect(count('create_requests')).toBe(0)
    expect(count('project_members')).toBe(0)
  })
})

describe('a bot created with a form key', () => {
  beforeEach(() => seedProject('proj1'))

  test('a retry with the same key finds the first bot and shows no token', async () => {
    const first = await createWorkspaceBot(db, ADMIN, {
      name: 'Reports',
      projectId: 'proj1',
      idempotencyKey: KEY,
    })
    const retry = await createWorkspaceBot(db, ADMIN, {
      name: 'Reports',
      projectId: 'proj1',
      idempotencyKey: KEY,
    })

    if (first.kind !== 'ok') throw new Error('expected a bot')
    expect(retry).toEqual({
      kind: 'already-created',
      botUserId: first.botUserId,
      name: 'Reports',
      email: first.email,
      projects: [{ name: 'Project proj1', role: 'contributor' }],
    })
    expect(count('users', "kind = 'bot'")).toBe(1)
    expect(count('cli_refresh_credentials')).toBe(1)
  })

  test('a stopped bot frees the key for a new bot', async () => {
    const first = await createWorkspaceBot(db, ADMIN, {
      name: 'Reports',
      projectId: 'proj1',
      idempotencyKey: KEY,
    })
    if (first.kind !== 'ok') throw new Error('expected a bot')
    await stopWorkspaceBot(db, ADMIN, first.botUserId)

    const again = await createWorkspaceBot(db, ADMIN, {
      name: 'Reports',
      projectId: 'proj1',
      idempotencyKey: KEY,
    })
    expect(again.kind).toBe('ok')
    expect(count('users', "kind = 'bot' AND bot_stopped_at IS NULL")).toBe(1)
  })

  test('a request that loses the race leaves no bot rows behind', async () => {
    sqliteRef.beforeNextBatch = async () => {
      sqlite
        .prepare(
          `INSERT INTO users (id, email, email_verified, name, created_at, updated_at, workspace_id, kind)
           VALUES ('winner', 'winner@bots.example', 1, 'Reports', '2026-12-13T00:00:00.000Z', '2026-12-13T00:00:00.000Z', 'ws1', 'bot')`,
        )
        .run()
      await claimKeyFirst('bot', 'winner')
    }

    expect(
      await createWorkspaceBot(db, ADMIN, {
        name: 'Digest',
        projectId: 'proj1',
        idempotencyKey: KEY,
      }),
    ).toEqual({
      kind: 'already-created',
      botUserId: 'winner',
      name: 'Reports',
      email: 'winner@bots.example',
      projects: [],
    })
    expect(count('users', "kind = 'bot'")).toBe(1)
    expect(count('cli_family_authorities')).toBe(0)
    expect(count('project_share_defaults')).toBe(0)
  })
})

test('cleanup deletes expired keys and keeps live ones', async () => {
  await createApiTokenOnce(db, 'admin1', 'Old', KEY)
  expireRequests()
  await createApiTokenOnce(db, 'admin1', 'New', OTHER_KEY)

  expect(await cleanupExpiredCreateRequests(db)).toBe(1)
  expect(sqlite.prepare('SELECT key_hash FROM create_requests').all()).toEqual([
    { key_hash: await computeTextSha256Hex(OTHER_KEY) },
  ])
})
