import { afterEach, beforeEach, expect, test } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { seedUser, seedWorkspace } from '~/test/db-seed-fixture'
import {
  disconnectMcp,
  listMcpConnections,
  setMcpAccess,
} from './connections.server'

let fixture: ReturnType<typeof createMigratedInMemoryDb>

beforeEach(() => {
  fixture = createMigratedInMemoryDb()
  seedWorkspace(fixture.sqlite)
  seedUser(fixture.sqlite, 'u1')
  seedUser(fixture.sqlite, 'u2')
  fixture.sqlite.exec(`
    INSERT INTO oauthClient(id,clientId,name,uri,redirectUris) VALUES
      ('c1','claude','Claude',NULL,'[]'),
      ('c2','nameless','  ','https://app.example.test/about','[]');
    INSERT INTO oauthConsent(id,clientId,userId,scopes,createdAt) VALUES
      ('k1','claude','u1','[]','2026-01-01T00:00:00.000Z'),
      ('k2','nameless','u1','[]','2026-01-02T00:00:00.000Z'),
      ('k3','claude','u2','[]','2026-01-01T00:00:00.000Z');
    INSERT INTO oauthRefreshToken(id,token,clientId,userId,scopes,createdAt,expiresAt) VALUES
      ('r1','t1','claude','u1','[]','2026-01-03T00:00:00.000Z','2026-02-03T00:00:00.000Z'),
      ('r2','t2','claude','u1','[]','2026-01-05T00:00:00.000Z','2026-02-05T00:00:00.000Z'),
      ('r3','t3','claude','u2','[]','2026-01-09T00:00:00.000Z','2026-02-09T00:00:00.000Z');
    INSERT INTO oauthAccessToken(id,token,clientId,userId,scopes) VALUES
      ('a1','x1','claude','u1','[]'),('a2','x2','claude','u2','[]');
  `)
})

afterEach(() => fixture.db.destroy())

const remaining = (table: string, column = 'userId') =>
  fixture.sqlite
    .prepare(`SELECT count(*) AS n FROM ${table} WHERE ${column} = 'u1'`)
    .get()?.n

test('lists only this person’s apps, last used first, each with a name', async () => {
  expect(await listMcpConnections(fixture.db, 'u1')).toEqual([
    {
      clientId: 'claude',
      name: 'Claude',
      access: 'write',
      connectedAt: '2026-01-01T00:00:00.000Z',
      lastUsedAt: '2026-01-05T00:00:00.000Z',
    },
    {
      clientId: 'nameless',
      name: 'app.example.test',
      access: 'write',
      connectedAt: '2026-01-02T00:00:00.000Z',
      lastUsedAt: null,
    },
  ])
})

test('switches one app of one person between reading and writing', async () => {
  const { db } = fixture
  const access = async (userId: string) =>
    Object.fromEntries(
      (await listMcpConnections(db, userId)).map((row) => [
        row.clientId,
        row.access,
      ]),
    )

  expect(await setMcpAccess(db, 'u1', 'claude', 'read')).toBe(true)
  expect(await setMcpAccess(db, 'u1', 'claude', 'read')).toBe(true)
  expect(await access('u1')).toEqual({ claude: 'read', nameless: 'write' })
  expect(await access('u2')).toEqual({ claude: 'write' })

  expect(await setMcpAccess(db, 'u1', 'claude', 'write')).toBe(true)
  expect(await access('u1')).toEqual({ claude: 'write', nameless: 'write' })
  expect(await setMcpAccess(db, 'u1', 'unknown', 'read')).toBe(false)
})

test('disconnecting one app ends its tokens and leaves everything else', async () => {
  const { db } = fixture
  await setMcpAccess(db, 'u1', 'claude', 'read')
  await disconnectMcp(db, 'u1', { clientId: 'claude' })

  expect(
    (await listMcpConnections(db, 'u1')).map((row) => row.clientId),
  ).toEqual(['nameless'])
  expect(remaining('oauthRefreshToken')).toBe(0)
  expect(remaining('oauthAccessToken')).toBe(0)
  expect(remaining('mcp_read_only_connections', 'user_id')).toBe(0)
  expect(await listMcpConnections(db, 'u2')).toMatchObject([
    { clientId: 'claude', lastUsedAt: '2026-01-09T00:00:00.000Z' },
  ])
})

test('disconnecting all apps keeps other people connected', async () => {
  const { db } = fixture
  await disconnectMcp(db, 'u1', 'all')
  expect(await listMcpConnections(db, 'u1')).toEqual([])
  expect(await listMcpConnections(db, 'u2')).toHaveLength(1)
})

test('leaves an installed app out of the list and out of disconnecting all', async () => {
  fixture.sqlite.exec(`
    INSERT INTO oauthClient(id,clientId,name,redirectUris) VALUES
      ('m','artifactshare-meetings','Artifact Share Meetings','[]');
    INSERT INTO oauthConsent(id,clientId,userId,scopes) VALUES
      ('km','artifactshare-meetings','u1','[]');
  `)
  expect(
    (await listMcpConnections(fixture.db, 'u1')).map((row) => row.clientId),
  ).toEqual(['claude', 'nameless'])
  await disconnectMcp(fixture.db, 'u1', 'all')
  expect(remaining('oauthConsent')).toBe(1)
  expect(await listMcpConnections(fixture.db, 'u1')).toEqual([])
})
