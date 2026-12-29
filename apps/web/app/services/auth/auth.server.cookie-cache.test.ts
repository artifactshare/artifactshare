import { createHmac } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import type { Kysely } from 'kysely'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { seedSession, seedUser, seedWorkspace } from '~/test/db-seed-fixture'
import {
  createD1MockFromSqliteRef,
  createMigratedInMemoryDb,
} from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'

const testRefs = vi.hoisted(() => ({
  authSecret: 'test-secret-with-enough-entropy-for-cookie-cache',
  sqliteRef: { current: null as DatabaseSync | null },
}))

vi.mock('cloudflare:workers', () => ({
  env: {
    DB: createD1MockFromSqliteRef(testRefs.sqliteRef),
    BETTER_AUTH_SECRET: testRefs.authSecret,
    BETTER_AUTH_URL: 'https://example.com',
    GOOGLE_CLIENT_ID: 'test-google-client-id',
    GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
  },
}))

import {
  getBrowserSessionContext,
  getSessionUser,
  normalizeBrowserSessionExpiry,
} from './auth.server'

const signedToken = `session_token=${signedCookieValue('unknown-session')}`

describe('getSessionUser cookie cache', () => {
  let sqlite: DatabaseSync
  let db: Kysely<DB>

  beforeEach(() => {
    const fixture = createMigratedInMemoryDb()
    sqlite = fixture.sqlite
    db = fixture.db
    testRefs.sqliteRef.current = sqlite
    seedWorkspace(sqlite)
    seedUser(sqlite, 'u1')
  })

  afterEach(async () => {
    testRefs.sqliteRef.current = null
    await db.destroy()
  })

  test('uses cookie cache for session data but reloads auth context from the canonical join', async () => {
    seedSession(sqlite, 'u1', 'sess_cookie_cache')
    const observed = countTableQueries(sqlite, [
      'sessions',
      'users',
      'workspaces',
      'workspace_domain_claims',
    ])
    testRefs.sqliteRef.current = observed.db

    const user = await getSessionUser(
      cachedSessionRequest({
        sessionToken: 'sess_cookie_cache',
        userId: 'u1',
      }),
    )

    expect(user).toMatchObject({
      id: 'u1',
      email: 'u1@example.com',
      name: 'User u1',
      image: null,
      locale: null,
      workspaceId: 'ws1',
      hd: 'example.com',
    })

    expect(observed.counts).toEqual({
      sessions: 0,
      users: 1,
      workspaces: 1,
      workspace_domain_claims: 1,
    })
  })

  test.each([
    ['2099-01-01T00:00:00.000Z', Date.parse('2099-01-01T00:00:00.000Z')],
    ['2099-01-01T09:00:00+09:00', Date.parse('2099-01-01T00:00:00.000Z')],
  ])(
    'exposes only normalized timezone-bearing session expiry %s',
    async (expiresAt, expected) => {
      seedSession(sqlite, 'u1', 'sess_cookie_cache')
      const context = await getBrowserSessionContext(
        cachedSessionRequest({
          sessionToken: 'sess_cookie_cache',
          userId: 'u1',
          expiresAt,
        }),
      )

      expect(context?.sessionExpiresAtMs).toBe(expected)
      expect(context?.user.id).toBe('u1')
    },
  )

  test('normalizes valid Date values and rejects unsupported expiry representations', () => {
    const past = new Date('2020-01-01T00:00:00.000Z')
    expect(normalizeBrowserSessionExpiry(past)).toBe(past.getTime())
    expect(normalizeBrowserSessionExpiry('2020-01-01T00:00:00.000Z')).toBe(
      past.getTime(),
    )
    expect(normalizeBrowserSessionExpiry('2099-01-01T00:00:00.000')).toBeNull()
    expect(normalizeBrowserSessionExpiry('not-a-date')).toBeNull()
    expect(normalizeBrowserSessionExpiry(Number.POSITIVE_INFINITY)).toBeNull()
    expect(normalizeBrowserSessionExpiry(undefined)).toBeNull()
  })

  test('rechecks domain claims on every request despite the cookie cache', async () => {
    seedSession(sqlite, 'u1', 'sess_cookie_cache')
    await getSessionUser(
      cachedSessionRequest({
        sessionToken: 'sess_cookie_cache',
        userId: 'u1',
      }),
    )
    const observed = countTableQueries(sqlite, ['workspace_domain_claims'])
    testRefs.sqliteRef.current = observed.db

    const user = await getSessionUser(
      cachedSessionRequest({
        sessionToken: 'sess_cookie_cache',
        userId: 'u1',
      }),
    )

    expect(user?.hd).toBe('example.com')
    expect(observed.counts).toEqual({ workspace_domain_claims: 1 })
  })

  test('ignores a stale cookie workspace after the user moves', async () => {
    seedSession(sqlite, 'u1', 'sess_cookie_cache')
    sqlite.exec(`
      INSERT INTO workspaces (id, name, created_at, self_upload_enabled)
      VALUES ('ws-current', 'Current', '2026-07-20T00:00:00.000Z', 0);
      UPDATE users SET workspace_id = 'ws-current' WHERE id = 'u1';
    `)

    await expect(
      getSessionUser(
        cachedSessionRequest({
          sessionToken: 'sess_cookie_cache',
          userId: 'u1',
        }),
      ),
    ).resolves.toMatchObject({
      workspaceId: 'ws-current',
      selfUploadEnabled: false,
    })
  })

  test('reflects self-upload changes on the next request', async () => {
    seedSession(sqlite, 'u1', 'sess_cookie_cache')
    const request = () =>
      cachedSessionRequest({
        sessionToken: 'sess_cookie_cache',
        userId: 'u1',
      })

    sqlite.exec(
      "UPDATE workspaces SET self_upload_enabled = 0 WHERE id = 'ws1'",
    )
    await expect(getSessionUser(request())).resolves.toMatchObject({
      selfUploadEnabled: false,
    })

    sqlite.exec(
      "UPDATE workspaces SET self_upload_enabled = 1 WHERE id = 'ws1'",
    )
    await expect(getSessionUser(request())).resolves.toMatchObject({
      selfUploadEnabled: true,
    })
  })

  test('reflects domain claim changes on the next request', async () => {
    seedSession(sqlite, 'u1', 'sess_cookie_cache')
    sqlite.exec(`
      UPDATE workspaces SET hd = NULL, email_domain = NULL WHERE id = 'ws1';
      INSERT INTO workspace_domain_claims (
        domain, workspace_id, source, provider_tenant_id, created_at, updated_at
      ) VALUES (
        'example.com', 'ws1', 'google_hd', NULL,
        '2026-07-20T00:00:00.000Z', '2026-07-20T00:00:00.000Z'
      );
    `)
    const request = () =>
      cachedSessionRequest({
        sessionToken: 'sess_cookie_cache',
        userId: 'u1',
      })

    await expect(getSessionUser(request())).resolves.toMatchObject({
      hd: 'example.com',
    })
    sqlite.exec(`
      UPDATE workspace_domain_claims
      SET domain = 'second.example'
      WHERE domain = 'example.com';
      UPDATE users SET email = 'u1@second.example' WHERE id = 'u1';
    `)
    await expect(getSessionUser(request())).resolves.toMatchObject({
      hd: 'second.example',
    })
  })

  // A lookup that throws answers 503, so a damaged cookie must not make it throw.
  test.each([
    ['a session token with a bad signature', 'session_token=x.y'],
    ['a session token that is not decodable', 'session_token=%E0%A4%A'],
    ['session data that is not base64', `${signedToken}; %session_data=%%%`],
    [
      'session data that is not JSON',
      `${signedToken}; %session_data=bm90IGpzb24`,
    ],
    ['session data of another shape', `${signedToken}; %session_data=e30`],
  ])('reads %s as no session', async (_name, cookie) => {
    await expect(
      getSessionUser(
        new Request('https://example.com/projects', {
          headers: {
            cookie: `__Secure-better-auth.${cookie.replace('%session_data', '__Secure-better-auth.session_data')}`,
          },
        }),
      ),
    ).resolves.toBeNull()
  })

  test('a damaged session data cookie does not sign the user out', async () => {
    seedSession(sqlite, 'u1', 'sess_cookie_cache')

    await expect(
      getSessionUser(
        new Request('https://example.com/projects', {
          headers: {
            cookie: `__Secure-better-auth.session_token=${signedCookieValue('sess_cookie_cache')}; __Secure-better-auth.session_data=%%%`,
          },
        }),
      ),
    ).resolves.toMatchObject({ id: 'u1' })
  })

  test('returns null when the cookie user is missing from the source tables', async () => {
    seedSession(sqlite, 'u1', 'sess_cookie_cache')
    sqlite.exec("DELETE FROM users WHERE id = 'u1'")

    await expect(
      getSessionUser(
        cachedSessionRequest({
          sessionToken: 'sess_cookie_cache',
          userId: 'u1',
        }),
      ),
    ).resolves.toBeNull()
  })

  test('returns null when the current workspace is missing from the source tables', async () => {
    seedSession(sqlite, 'u1', 'sess_cookie_cache')
    sqlite.exec('PRAGMA foreign_keys = OFF')
    sqlite.exec("DELETE FROM workspaces WHERE id = 'ws1'")

    await expect(
      getSessionUser(
        cachedSessionRequest({
          sessionToken: 'sess_cookie_cache',
          userId: 'u1',
        }),
      ),
    ).resolves.toBeNull()
  })

  test('refreshes a just-created cached session image from the user row', async () => {
    seedSession(sqlite, 'u1', 'sess_cookie_cache')
    sqlite
      .prepare("UPDATE users SET image = ? WHERE id = 'u1'")
      .run('https://example.com/api/avatar/u1')
    const observed = countTableQueries(sqlite, ['sessions', 'users'])
    testRefs.sqliteRef.current = observed.db

    const user = await getSessionUser(
      cachedSessionRequest({
        sessionToken: 'sess_cookie_cache',
        userId: 'u1',
        updatedAt: new Date().toISOString(),
      }),
    )

    expect(user?.image).toBe('https://example.com/api/avatar/u1')
    expect(observed.counts).toEqual({ sessions: 0, users: 2 })
  })

  test('treats a domain claim workspace as an organization context', async () => {
    seedSession(sqlite, 'u1', 'sess_cookie_cache')
    sqlite.exec(`
      UPDATE workspaces
      SET hd = NULL, email_domain = 'example.com'
      WHERE id = 'ws1';

      INSERT INTO workspace_domain_claims (
        domain, workspace_id, source, provider_tenant_id, created_at, updated_at
      )
      VALUES (
        'example.com', 'ws1', 'microsoft_verified_domain', 'tenant-1',
        '2026-06-26T00:00:00.000Z', '2026-06-26T00:00:00.000Z'
      );

    `)

    const user = await getSessionUser(
      cachedSessionRequest({
        sessionToken: 'sess_cookie_cache',
        userId: 'u1',
      }),
    )

    expect(user).toMatchObject({
      workspaceId: 'ws1',
      hd: 'example.com',
      msTenantId: null,
    })
  })

  test('preserves a Google hosted domain that differs from the user email domain', async () => {
    seedSession(sqlite, 'u1', 'sess_cookie_cache')
    sqlite.exec(`
      UPDATE users SET email = 'u1@alias.example' WHERE id = 'u1';
      UPDATE workspaces SET hd = NULL, email_domain = 'corp.com' WHERE id = 'ws1';
      INSERT INTO workspace_domain_claims (
        domain, workspace_id, source, provider_tenant_id, created_at, updated_at
      ) VALUES
      (
        'corp.com', 'ws1', 'google_hd', NULL,
        '2026-06-26T00:00:00.000Z', '2026-06-26T00:00:00.000Z'
      ),
      (
        'alias.example', 'ws1', 'microsoft_verified_domain', 'tenant-other',
        '2026-06-26T00:00:00.000Z', '2026-06-26T00:00:00.000Z'
      );
    `)

    await expect(
      getSessionUser(
        cachedSessionRequest({
          sessionToken: 'sess_cookie_cache',
          userId: 'u1',
        }),
      ),
    ).resolves.toMatchObject({ workspaceId: 'ws1', hd: 'corp.com' })
  })

  test('leaves an ownerless claimed workspace unchanged during browser session resolution', async () => {
    seedSession(sqlite, 'u1', 'sess_cookie_cache')
    sqlite.exec(`
      UPDATE workspaces SET hd = NULL, email_domain = 'example.com' WHERE id = 'ws1';
      UPDATE workspace_members
      SET role = 'member', status = 'active'
      WHERE workspace_id = 'ws1' AND user_id = 'u1';
      INSERT INTO users (
        id, email, email_verified, name, created_at, updated_at, workspace_id
      ) VALUES (
        'u-admin', 'admin@example.com', 1, 'Admin',
        '2026-06-26T00:00:00.000Z', '2026-06-26T00:00:00.000Z', 'ws1'
      );
      INSERT INTO workspace_members (
        workspace_id, user_id, role, status, created_at, updated_at
      ) VALUES (
        'ws1', 'u-admin', 'admin', 'active',
        '2026-06-26T00:00:00.000Z', '2026-06-26T00:00:00.000Z'
      );
      INSERT INTO workspace_domain_claims (
        domain, workspace_id, source, provider_tenant_id, created_at, updated_at
      ) VALUES (
        'example.com', 'ws1', 'google_hd', NULL,
        '2026-06-26T00:00:00.000Z', '2026-06-26T00:00:00.000Z'
      );
    `)

    const memberships = sqlite.prepare(
      'SELECT * FROM workspace_members ORDER BY workspace_id, user_id',
    )
    const before = memberships.all()
    await expect(
      getSessionUser(
        cachedSessionRequest({
          sessionToken: 'sess_cookie_cache',
          userId: 'u1',
        }),
      ),
    ).resolves.toMatchObject({ workspaceId: 'ws1', hd: 'example.com' })
    expect(memberships.all()).toEqual(before)
  })

  test('uses the claim matching the user email in a multi-domain workspace', async () => {
    seedSession(sqlite, 'u1', 'sess_cookie_cache')
    sqlite.exec(`
      UPDATE workspaces SET hd = NULL, email_domain = NULL WHERE id = 'ws1';
      INSERT INTO workspace_domain_claims (
        domain, workspace_id, source, provider_tenant_id, created_at, updated_at
      ) VALUES
        ('another.example', 'ws1', 'microsoft_verified_domain', 'tenant-1',
         '2026-06-26T00:00:00.000Z', '2026-06-26T00:00:00.000Z'),
        ('example.com', 'ws1', 'microsoft_verified_domain', 'tenant-1',
         '2026-06-26T00:00:00.000Z', '2026-06-26T00:00:00.000Z');
    `)

    await expect(
      getSessionUser(
        cachedSessionRequest({
          sessionToken: 'sess_cookie_cache',
          userId: 'u1',
        }),
      ),
    ).resolves.toMatchObject({ hd: 'example.com' })
  })

  test('uses a legacy duplicate claim through the canonical Microsoft tenant', async () => {
    seedSession(sqlite, 'u1', 'sess_cookie_cache')
    sqlite.exec(`
      UPDATE workspaces
      SET hd = NULL, email_domain = NULL, ms_tenant_id = 'tenant-1'
      WHERE id = 'ws1';
      INSERT INTO workspaces (id, hd, name, created_at, email_domain)
      VALUES ('ws-duplicate', NULL, 'example.com',
              '2026-06-26T00:00:00.000Z', 'example.com');
      INSERT INTO workspace_domain_claims (
        domain, workspace_id, source, provider_tenant_id, created_at, updated_at
      ) VALUES (
        'example.com', 'ws-duplicate', 'microsoft_verified_domain', 'tenant-1',
        '2026-06-26T00:00:00.000Z', '2026-06-26T00:00:00.000Z'
      );
    `)

    await expect(
      getSessionUser(
        cachedSessionRequest({
          sessionToken: 'sess_cookie_cache',
          userId: 'u1',
        }),
      ),
    ).resolves.toMatchObject({
      workspaceId: 'ws1',
      hd: 'example.com',
      msTenantId: 'tenant-1',
    })
  })

  test('cookie resolution keeps the current workspace while a domain claim move is pending', async () => {
    seedSession(sqlite, 'u1', 'sess_cookie_cache')
    sqlite.exec(`
      UPDATE workspaces
      SET hd = NULL, email_domain = NULL, self_upload_enabled = 0,
          storage_used_bytes = 0,
          name = 'u1@example.com''s workspace'
      WHERE id = 'ws1';

      INSERT INTO workspaces (
        id, hd, name, created_at, email_domain, self_upload_enabled
      )
      VALUES (
        'ws-claimed', NULL, 'example.com', '2026-06-26T00:00:00.000Z',
        'example.com', 1
      );

      INSERT INTO workspace_domain_claims (
        domain, workspace_id, source, provider_tenant_id, created_at, updated_at
      )
      VALUES (
        'example.com', 'ws-claimed', 'microsoft_verified_domain', 'tenant-1',
        '2026-06-26T00:00:00.000Z', '2026-06-26T00:00:00.000Z'
      );

      INSERT INTO pending_signup_analytics (
        user_id, method, workspace_created, created_at, claimed_at, tracked_at
      ) VALUES (
        'u1', 'email', 1, '2026-06-26T00:00:00.000Z', NULL, NULL
      );
    `)

    const memberships = db
      .selectFrom('workspace_members')
      .selectAll()
      .orderBy('workspace_id')
      .orderBy('user_id')
    const before = await memberships.execute()

    const user = await getSessionUser(
      cachedSessionRequest({
        sessionToken: 'sess_cookie_cache',
        userId: 'u1',
      }),
    )

    expect(user).toMatchObject({
      id: 'u1',
      workspaceId: 'ws1',
      selfUploadEnabled: false,
    })
    expect(
      sqlite.prepare("SELECT workspace_id FROM users WHERE id = 'u1'").get(),
    ).toEqual({ workspace_id: 'ws1' })
    expect(
      sqlite
        .prepare(
          "SELECT workspace_created FROM pending_signup_analytics WHERE user_id = 'u1'",
        )
        .get(),
    ).toEqual({ workspace_created: 1 })
    expect(await memberships.execute()).toEqual(before)
  })
})

function cachedSessionRequest({
  sessionToken,
  userId,
  updatedAt = '2026-06-11T00:00:00.000Z',
  expiresAt = '2099-01-01T00:00:00.000Z',
}: {
  sessionToken: string
  userId: string
  updatedAt?: string
  expiresAt?: string
}): Request {
  return new Request('https://example.com/projects', {
    headers: {
      cookie: [
        `__Secure-better-auth.session_token=${signedCookieValue(sessionToken)}`,
        `__Secure-better-auth.session_data=${sessionDataCookie({ sessionToken, userId, updatedAt, expiresAt })}`,
      ].join('; '),
    },
  })
}

function sessionDataCookie({
  sessionToken,
  userId,
  updatedAt,
  expiresAt,
}: {
  sessionToken: string
  userId: string
  updatedAt: string
  expiresAt: string
}): string {
  const session = {
    session: {
      id: 'sess1',
      token: sessionToken,
      userId,
      expiresAt,
      createdAt: '2026-06-11T00:00:00.000Z',
      updatedAt,
    },
    user: {
      id: userId,
      email: `${userId}@example.com`,
      emailVerified: true,
      name: `User ${userId}`,
      image: null,
      createdAt: '2026-05-26T00:00:00.000Z',
      updatedAt: '2026-05-26T00:00:00.000Z',
      workspaceId: 'ws1',
      locale: null,
    },
    updatedAt: Date.parse(updatedAt),
    version: '1',
  }
  const cookieExpiresAt = Date.now() + 5 * 60 * 1000
  const signature = hmacBase64UrlNoPad(
    JSON.stringify({ ...session, expiresAt: cookieExpiresAt }),
  )

  return base64Url(
    JSON.stringify({
      session,
      expiresAt: cookieExpiresAt,
      signature,
    }),
  )
}

function signedCookieValue(value: string): string {
  const signature = createHmac('sha256', testRefs.authSecret)
    .update(value)
    .digest('base64')
  return encodeURIComponent(`${value}.${signature}`)
}

function hmacBase64UrlNoPad(value: string): string {
  return createHmac('sha256', testRefs.authSecret)
    .update(value)
    .digest('base64url')
}

function base64Url(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url')
}

function countTableQueries(db: DatabaseSync, tables: string[]) {
  const counts = Object.fromEntries(
    tables.map((table) => [table, 0]),
  ) as Record<string, number>
  return {
    counts,
    db: new Proxy(db, {
      get(target, prop, receiver) {
        if (prop === 'prepare') {
          return (sql: string) => {
            for (const table of tables) {
              if (new RegExp(`\\b${table}\\b`, 'i').test(sql)) counts[table]!++
            }
            return target.prepare(sql)
          }
        }
        return Reflect.get(target, prop, receiver)
      },
    }),
  }
}
