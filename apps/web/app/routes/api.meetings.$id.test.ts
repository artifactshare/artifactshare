import type { DatabaseSync } from 'node:sqlite'
import type { CliAuthority } from '~/lib/cli-authority-policy'
import { publisherAuthority, sessionUser } from '~/test/auth-fixtures'
import { routeContext } from '~/test/route-args'
import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { r2OnMemory } from '~/test/r2-on-memory'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'

const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))
const r2 = vi.hoisted(() => ({ current: null as unknown as R2Bucket }))
const flags = vi.hoisted(() => ({ on: 'meetings' }))
vi.mock('cloudflare:workers', async () => {
  const { createD1MockFromSqliteRef } = await import('~/test/sqlite-fixture')
  return {
    env: {
      BETTER_AUTH_URL: 'https://example.com',
      DB: createD1MockFromSqliteRef(sqliteRef),
      get BUCKET() {
        return r2.current
      },
      get DEV_FLAGS() {
        return flags.on
      },
    },
  }
})
import { loader } from './api.meetings'
import { action } from './api.meetings.$id'

const ID = 'abc123def4'
const meeting = {
  started_at: '2026-12-26T01:00:00.000Z',
  seconds: 1800,
  transcript: [{ start: 0, speaker: '自分', text: 'では始めます' }],
  notes: '次回は火曜',
}
let sqlite: DatabaseSync

beforeEach(() => {
  flags.on = 'meetings'
  r2.current = r2OnMemory()
  sqlite = createMigratedInMemoryDb().sqlite
  sqliteRef.current = sqlite
  sqlite.exec(`
    INSERT INTO workspaces (id, name, created_at) VALUES ('ws1', 'Workspace', '2026-09-01');
    INSERT INTO users (id, email, name, created_at, updated_at, workspace_id) VALUES
      ('u1', 'recorder@example.com', 'Recorder', '2026-09-01', '2026-09-01', 'ws1'),
      ('u2', 'colleague@example.com', 'Colleague', '2026-09-01', '2026-09-01', 'ws1');
    INSERT INTO publisher_clients (id, user_id, workspace_id, name, created_at) VALUES
      ('client-1', 'u1', 'ws1', 'Recorder app', '2026-09-01'),
      ('client-2', 'u1', 'ws1', 'Other app', '2026-09-01');
    INSERT INTO cli_family_authorities (family_id, user_id, preset, workspace_id, publisher_client_id, status, created_at, updated_at)
      VALUES ('family-1', 'u1', 'publisher', 'ws1', 'client-1', 'active', '2026-09-01', '2026-09-01');
    INSERT INTO cli_refresh_credentials (id, user_id, token_hash, family_id, expires_at, created_at)
      VALUES ('refresh-1', 'u1', 'hash', 'family-1', '2099-01-01', '2026-09-01');
    INSERT INTO artifact_containers (id, workspace_id, kind, owner_user_id, created_by_id, name, created_at, updated_at)
      VALUES ('c1', 'ws1', 'inbox', 'u1', 'u1', 'Home', '2026-09-01', '2026-09-01');
    INSERT INTO shareables (id, workspace_id, owner_user_id, name, artifact_kind, visibility, created_at, updated_at, container_id, created_by_publisher_client_id)
      VALUES ('${ID}', 'ws1', 'u1', 'minutes.md', 'markdown_page', 'private', '2026-09-01', '2026-09-01', 'c1', 'client-1');
  `)
})
afterEach(() => {
  sqlite.close()
  sqliteRef.current = null
})

function put(
  body: unknown,
  authority: CliAuthority | null = publisherAuthority(),
) {
  return action({
    context: routeContext({ user: sessionUser(), cliAuthority: authority }),
    params: { id: ID },
    request: new Request(`https://example.com/api/meetings/${ID}`, {
      method: 'PUT',
      body: JSON.stringify(body),
    }),
  } as never)
}

async function contents() {
  const { objects } = await r2.current.list()
  return Promise.all(
    objects.map(async ({ key }) => ({
      key,
      content: JSON.parse(await (await r2.current.get(key))!.text()),
    })),
  )
}

function rows() {
  return sqlite.prepare('SELECT * FROM meetings').all()
}

test('the app that made the minutes attaches the meeting and replaces it later', async () => {
  expect((await put(meeting)).status).toBe(200)
  expect(rows()).toMatchObject([
    {
      shareable_id: ID,
      recorder_user_id: 'u1',
      started_at: meeting.started_at,
      seconds: 1800,
    },
  ])
  const { transcript, notes } = meeting
  expect(await contents()).toEqual([
    { key: rows()[0]!.r2_key, content: { transcript, notes } },
  ])
  expect((await put({ ...meeting, notes: '次回は水曜' })).status).toBe(200)
  expect(await contents()).toEqual([
    {
      key: rows()[0]!.r2_key,
      content: { transcript, notes: '次回は水曜' },
    },
  ])
})

test('keeps the data of the app as it came, and takes a meeting without it', async () => {
  const appData = {
    version: 1,
    follows: 1766700000000,
    minutes: { todos: [{ what: '送る', at: '00:10', done: false }] },
  }
  expect((await put({ ...meeting, app_data: appData })).status).toBe(200)
  expect(await contents()).toMatchObject([{ content: { app_data: appData } }])
  expect((await put({ ...meeting, app_data: 'text' })).status).toBe(400)
  expect((await put(meeting)).status).toBe(200)
  expect((await contents())[0]!.content).not.toHaveProperty('app_data')
})

test.each([
  ['made by another app', "created_by_publisher_client_id = 'client-2'"],
  ['handed to a colleague', "owner_user_id = 'u2'"],
  ['not a page', "artifact_kind = 'static_site'"],
])('refuses a file that was %s', async (_, change) => {
  sqlite.exec(`UPDATE shareables SET ${change}`)
  expect((await put(meeting)).status).toBe(404)
  expect(rows()).toEqual([])
  expect(await contents()).toEqual([])
})

test('keeps the text of the first recorder when another user already has the meeting', async () => {
  await put(meeting)
  sqlite.exec("UPDATE meetings SET recorder_user_id = 'u2'")
  const before = await contents()
  expect((await put({ ...meeting, notes: '別の人' })).status).toBe(404)
  expect(await contents()).toEqual(before)
})

test('takes the meeting after the minutes became HTML', async () => {
  await put(meeting)
  sqlite.exec("UPDATE shareables SET artifact_kind = 'html_page'")
  expect((await put({ ...meeting, notes: '次回は水曜' })).status).toBe(200)
  expect(await contents()).toMatchObject([{ content: { notes: '次回は水曜' } }])
})

test('refuses every other credential', async () => {
  expect((await put(meeting, null)).status).toBe(403)
  expect((await put(meeting, { kind: 'unrestricted' })).status).toBe(403)
  expect(rows()).toEqual([])
})

test('refuses a malformed or an oversized meeting', async () => {
  expect((await put({ ...meeting, seconds: -1 })).status).toBe(400)
  expect((await put({ ...meeting, notes: 'あ'.repeat(600_000) })).status).toBe(
    413,
  )
  expect(rows()).toEqual([])
})

test('the transcript goes away with the file', async () => {
  await put(meeting)
  sqlite.exec('PRAGMA foreign_keys = ON; DELETE FROM shareables')
  expect(rows()).toEqual([])
})

test('a workspace without the feature takes no meeting, and the app can tell', async () => {
  const enabled = async () => {
    const response = await loader({
      context: routeContext({ user: sessionUser() }),
    } as never)
    return response.json()
  }
  expect(await enabled()).toEqual({ enabled: true })
  flags.on = ''
  expect(await enabled()).toEqual({ enabled: false })
  expect((await put(meeting)).status).toBe(403)
  expect(rows()).toEqual([])
})
