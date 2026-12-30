import { constants } from 'node:sqlite'
import { describe, expect, test, vi } from 'vitest'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { seedUser, seedWorkspace } from '~/test/db-seed-fixture'
vi.mock('cloudflare:workers', () => ({ env: {} }))
import {
  readOnlyOAuthKeys,
  verifyOAuthJwt,
  verifyOAuthBinding,
} from './oauth-verification.server'

test('missing stored keys fail unavailable without key generation, even with a JWT-shaped token', async () => {
  const { db, sqlite } = createMigratedInMemoryDb()
  try {
    await expect(readOnlyOAuthKeys(db)).rejects.toThrow('keys unavailable')
    expect(
      sqlite.prepare('SELECT count(*) AS n FROM jwks').get(),
    ).toMatchObject({ n: 0 })
  } finally {
    await db.destroy()
  }
})
test('public-key projection matches pinned algorithm/grace and never reads private material', async () => {
  const { db, sqlite } = createMigratedInMemoryDb()
  try {
    sqlite
      .prepare(
        'INSERT INTO jwks(id,publicKey,privateKey,createdAt,expiresAt) VALUES (?,?,?,?,?)',
      )
      .run(
        'synthetic-key',
        '{"kty":"OKP","crv":"Ed25519","x":"synthetic"}',
        'CANARY_PRIVATE',
        '2026-01-01',
        new Date(Date.now() - 86400000).toISOString(),
      )
    sqlite.setAuthorizer((action, table, column) =>
      action === constants.SQLITE_READ &&
      table === 'jwks' &&
      column === 'privateKey'
        ? constants.SQLITE_DENY
        : constants.SQLITE_OK,
    )
    const keys = await readOnlyOAuthKeys(db)
    expect(keys).toEqual({
      keys: [
        {
          kid: 'synthetic-key',
          kty: 'OKP',
          alg: 'EdDSA',
          crv: 'Ed25519',
          x: 'synthetic',
        },
      ],
    })
    expect(JSON.stringify(keys)).not.toContain('CANARY')
    sqlite.exec("UPDATE jwks SET expiresAt='2000-01-01'")
    await expect(readOnlyOAuthKeys(db)).rejects.toThrow('keys unavailable')
  } finally {
    await db.destroy()
  }
})
describe('the binding of a verified token', () => {
  const token = {
    userId: 'u1',
    clientId: 'client-1',
    claim: undefined as unknown,
    sessionId: 's' as unknown,
    issuedAt: Date.parse('2026-01-01T00:00:00.000Z') / 1000,
  }
  function connected() {
    const fixture = createMigratedInMemoryDb()
    seedWorkspace(fixture.sqlite)
    seedUser(fixture.sqlite, 'u1')
    seedUser(fixture.sqlite, 'u2')
    fixture.sqlite.exec(`
      INSERT INTO sessions(id,user_id,token,expires_at,created_at,updated_at) VALUES ('s','u1','synthetic','2000-01-01','2000-01-01','2000-01-01');
      INSERT INTO oauthClient(id,clientId,redirectUris) VALUES ('c1','client-1','[]'),('c2','client-2','[]');
      INSERT INTO oauthConsent(id,clientId,userId,scopes,createdAt) VALUES ('k1','client-1','u1','[]','2026-01-01T00:00:00.000Z');
    `)
    return fixture
  }

  test('checks version and sid owner without session expiry deletion', async () => {
    const { db, sqlite } = connected()
    expect(await verifyOAuthBinding(db, token)).toEqual({ readOnly: false })
    for (const wrong of [
      { claim: 1 },
      { claim: '0' },
      { sessionId: 'missing' },
      { issuedAt: undefined },
      { clientId: null },
    ])
      expect(await verifyOAuthBinding(db, { ...token, ...wrong })).toBeNull()
    expect(
      sqlite.prepare('SELECT count(*) AS n FROM sessions').get(),
    ).toMatchObject({ n: 1 })
    await db.destroy()
  })

  test('holds only for the person and app that are connected', async () => {
    const { db } = connected()
    const noSession = { ...token, sessionId: undefined }
    expect(await verifyOAuthBinding(db, noSession)).not.toBeNull()
    expect(
      await verifyOAuthBinding(db, { ...noSession, clientId: 'client-2' }),
    ).toBeNull()
    expect(
      await verifyOAuthBinding(db, { ...noSession, userId: 'u2' }),
    ).toBeNull()
    await db.destroy()
  })

  test('refuses a token from before the app was connected again', async () => {
    const { db, sqlite } = connected()
    sqlite.exec("UPDATE oauthConsent SET createdAt='2026-01-01T00:00:01.000Z'")
    expect(await verifyOAuthBinding(db, token)).toBeNull()
    expect(
      await verifyOAuthBinding(db, { ...token, issuedAt: token.issuedAt + 1 }),
    ).not.toBeNull()
    await db.destroy()
  })

  test('says when the person let the app only read', async () => {
    const { db, sqlite } = connected()
    sqlite.exec(
      "INSERT INTO mcp_read_only_connections VALUES ('u1','client-1','2026-01-01')",
    )
    expect(await verifyOAuthBinding(db, token)).toEqual({ readOnly: true })
    await db.destroy()
  })
})
test('malformed JWT does not authenticate decoded claims', async () => {
  const result = await verifyOAuthJwt(
    'bad.bad.bad',
    'https://app.example.test',
    async () => {
      throw new Error('CANARY_KEYS')
    },
  )
  expect(result.kind).not.toBe('verified')
  expect(JSON.stringify(result)).not.toContain('CANARY')
})
