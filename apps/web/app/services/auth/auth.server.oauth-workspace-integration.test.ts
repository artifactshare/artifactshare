import { generateKeyPairSync, sign } from 'node:crypto'
import { afterEach, describe, expect, test, vi } from 'vitest'
import type { DatabaseSync } from 'node:sqlite'
import { createMigratedInMemoryDb } from '~/test/sqlite-fixture'
import { createD1BatchDbMock, createD1BatchFixture } from '~/test/d1-batch-mock'

const sqliteRef = vi.hoisted(() => ({
  current: null as DatabaseSync | null,
}))
const bucketPutMock = vi.hoisted(() => vi.fn())
const bucketHeadMock = vi.hoisted(() => vi.fn())

vi.mock('cloudflare:workers', () => ({
  env: (() => {
    const batchDb = createD1BatchDbMock({ sqlite: sqliteRef })
    return {
      BUCKET: { head: bucketHeadMock, put: bucketPutMock },
      DB: {
        prepare: (sql: string) => ({
          bind: (...params: unknown[]) => ({
            sql,
            params,
            all: async () => {
              const sqlite = sqliteRef.current
              if (!sqlite) throw new Error('sqlite not bound in test')
              const statement = sqlite.prepare(sql)
              const isQuery = /\bRETURNING\b|^\s*(SELECT|WITH|PRAGMA)/i.test(
                sql,
              )
              const rows = isQuery
                ? statement.all(...(params as never[]))
                : (statement.run(...(params as never[])), [])
              return {
                results: rows,
                success: true,
                meta: { changes: 0, last_row_id: null },
              }
            },
            run: async () => {
              const sqlite = sqliteRef.current
              if (!sqlite) throw new Error('sqlite not bound in test')
              const result = sqlite.prepare(sql).run(...(params as never[]))
              return {
                success: true,
                meta: {
                  changes: Number(result.changes),
                  last_row_id: Number(result.lastInsertRowid),
                },
              }
            },
          }),
        }),
        batch: batchDb.batch,
      },
      BETTER_AUTH_SECRET: 'test-secret',
      BETTER_AUTH_URL: 'https://example.com',
      GOOGLE_CLIENT_ID: 'test-google-client-id',
      GOOGLE_CLIENT_SECRET: 'test-google-client-secret',
      MICROSOFT_CLIENT_ID: 'test-microsoft-client-id',
      MICROSOFT_CLIENT_SECRET: 'test-microsoft-client-secret',
    }
  })(),
}))

import { betterAuth, type BetterAuthOptions } from 'better-auth'
import { runWithEndpointContext } from '@better-auth/core/context'
import { createAuth } from './auth.server'
import { ensureWorkspaceDomainClaim } from '../workspace/workspace-domain-claims.server'

const NOW = '2026-06-26T00:00:00.000Z'

function createGoogleIdToken(payload: Record<string, unknown>): string {
  const header = Buffer.from(
    JSON.stringify({ alg: 'RS256', typ: 'JWT' }),
  ).toString('base64url')
  const body = Buffer.from(JSON.stringify(payload), 'utf8').toString(
    'base64url',
  )
  return `${header}.${body}.sig`
}

type AuthContext = {
  socialProviders: Array<{
    id: string
    getUserInfo: (tokens: { idToken: string }) => Promise<{
      user: Record<string, unknown>
    } | null>
  }>
  internalAdapter: {
    createUser: (user: Record<string, unknown>) => Promise<{ id: string }>
    createAccount: (account: Record<string, unknown>) => Promise<{ id: string }>
    updateAccount: (
      id: string,
      account: Record<string, unknown>,
    ) => Promise<unknown>
  }
}

async function getAuthContext(): Promise<AuthContext> {
  const auth = createAuth() as unknown as {
    $context: Promise<AuthContext>
  }
  return await auth.$context
}

async function createGoogleUserThroughCallback(
  context: AuthContext,
  payload: Record<string, unknown>,
): Promise<{ id: string; idToken: string }> {
  const idToken = createGoogleIdToken(payload)
  const google = context.socialProviders.find(
    (provider) => provider.id === 'google',
  )
  expect(google).toBeDefined()

  const mapped = await google!.getUserInfo({ idToken })
  expect(mapped?.user).toMatchObject({
    email: payload.email,
    emailVerified: true,
  })
  expect(mapped?.user).not.toHaveProperty('_hd')
  expect(mapped?.user).not.toHaveProperty('_authRoute')

  const id = await runWithEndpointContext(
    {
      path: '/callback/:id',
      params: { id: 'google' },
      context: context as any,
    },
    async () => {
      const user = await context.internalAdapter.createUser(mapped!.user)
      await context.internalAdapter.createAccount({
        userId: user.id,
        providerId: 'google',
        accountId: payload.sub,
        idToken,
      })
      return user.id
    },
  )

  return { id, idToken }
}

async function seedClaim(
  db: ReturnType<typeof createMigratedInMemoryDb>['db'],
  workspaceId: string,
  domain = 'corp.com',
) {
  await db
    .insertInto('workspaces')
    .values({
      id: workspaceId,
      hd: null,
      name: domain,
      created_at: NOW,
      email_domain: domain,
      self_upload_enabled: 1,
      link_expiry_default_days: 30,
      link_expiry_max_days: null,
    })
    .execute()
  await ensureWorkspaceDomainClaim(db, {
    domain,
    workspaceId,
    source: 'google_hd',
    now: NOW,
  })
}

async function expectUserWorkspaceMember(
  db: ReturnType<typeof createMigratedInMemoryDb>['db'],
  userId: string,
  workspaceId: string,
  role: 'owner' | 'member',
) {
  await expect(
    db
      .selectFrom('users')
      .select('workspace_id')
      .where('id', '=', userId)
      .executeTakeFirstOrThrow(),
  ).resolves.toEqual({ workspace_id: workspaceId })
  await expect(
    db
      .selectFrom('workspace_members')
      .select(['user_id', 'role', 'status'])
      .where('workspace_id', '=', workspaceId)
      .where('user_id', '=', userId)
      .where('status', '=', 'active')
      .executeTakeFirstOrThrow(),
  ).resolves.toEqual({ user_id: userId, role, status: 'active' })
}

describe('Better Auth OAuth workspace integration', () => {
  let fixture: ReturnType<typeof createMigratedInMemoryDb> | null = null

  afterEach(async () => {
    await fixture?.db.destroy()
    fixture = null
    sqliteRef.current = null
  })

  test('a returning Google ID-token sign-in repairs the linked user’s ownerless workspace', async () => {
    fixture = createD1BatchFixture({ sqlite: sqliteRef })
    sqliteRef.current = fixture.sqlite
    const profile = {
      sub: 'google-returning',
      email: 'returning@example.com',
      email_verified: true,
      name: 'Returning user',
    }
    const { id } = await createGoogleUserThroughCallback(
      await getAuthContext(),
      profile,
    )
    const user = await fixture.db
      .selectFrom('users')
      .select('workspace_id')
      .where('id', '=', id)
      .executeTakeFirstOrThrow()
    await fixture.db
      .deleteFrom('workspace_members')
      .where('user_id', '=', id)
      .execute()
    const keys = generateKeyPairSync('rsa', { modulusLength: 2048 })
    const jwk = {
      ...keys.publicKey.export({ format: 'jwk' }),
      kid: 'test-key',
      alg: 'RS256',
      use: 'sig',
    }
    const now = Math.floor(Date.now() / 1000)
    const payload = {
      ...profile,
      iss: 'https://accounts.google.com',
      aud: 'test-google-client-id',
      iat: now,
      exp: now + 600,
    }
    const input = [{ kid: jwk.kid, alg: jwk.alg }, payload]
      .map((value) => Buffer.from(JSON.stringify(value)).toString('base64url'))
      .join('.')
    const token =
      input +
      '.' +
      sign('RSA-SHA256', Buffer.from(input), keys.privateKey).toString(
        'base64url',
      )
    const fetchKeys = vi
      .spyOn(globalThis, 'fetch')
      .mockImplementation(async (url) => {
        if (String(url) !== 'https://www.googleapis.com/oauth2/v3/certs')
          throw new Error('Unexpected provider request')
        return Response.json({ keys: [jwk] })
      })
    try {
      const response = await createAuth().handler(
        new Request('https://example.com/api/auth/sign-in/social', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ provider: 'google', idToken: { token } }),
        }),
      )
      expect(response.status).toBe(200)
      expect(await response.json()).toMatchObject({ user: { id } })
      await expectUserWorkspaceMember(
        fixture.db,
        id,
        user.workspace_id,
        'owner',
      )
    } finally {
      fetchKeys.mockRestore()
    }
  })

  test.each(['google', 'microsoft'])(
    'a returning %s callback moves the linked user and repairs the claimed workspace',
    async (provider) => {
      fixture = createD1BatchFixture({ sqlite: sqliteRef })
      sqliteRef.current = fixture.sqlite
      const { db } = fixture
      const context = await betterAuth<BetterAuthOptions>(createAuth().options)
        .$context
      const callback = {
        path: '/callback/:id',
        params: { id: provider },
        context,
      }
      const userId = await runWithEndpointContext(callback, async () => {
        const user = await context.internalAdapter.createUser(
          {
            email: 'returning@corp.com',
            emailVerified: true,
            name: 'Returning user',
          },
          { method: 'oauth', oauth: { providerId: provider, profile: {} } },
        )
        await context.internalAdapter.createAccount({
          userId: user.id,
          providerId: provider,
          accountId: 'returning-account',
        })
        return user.id
      })
      await seedClaim(db, 'ws-claimed')

      await runWithEndpointContext(callback, () =>
        context.internalAdapter.createSession(userId),
      )

      await expectUserWorkspaceMember(db, userId, 'ws-claimed', 'owner')
    },
  )

  test('Google hd joins an existing claim through profile mapping and hooks', async () => {
    fixture = createD1BatchFixture({ sqlite: sqliteRef })
    sqliteRef.current = fixture.sqlite
    const { db } = fixture
    await seedClaim(db, 'ws-existing-hd')

    const { id: userId, idToken } = await createGoogleUserThroughCallback(
      await getAuthContext(),
      {
        sub: 'google-sub-hd',
        email: 'alice@corp.com',
        email_verified: true,
        hd: 'corp.com',
        name: 'Alice',
      },
    )

    await expectUserWorkspaceMember(db, userId, 'ws-existing-hd', 'owner')
    await expect(
      db
        .selectFrom('accounts')
        .select(['user_id', 'provider_id', 'id_token'])
        .execute(),
    ).resolves.toEqual([
      { user_id: userId, provider_id: 'google', id_token: idToken },
    ])
  })

  test('Google without hd matches an existing claim through the account hook', async () => {
    fixture = createD1BatchFixture({ sqlite: sqliteRef })
    sqliteRef.current = fixture.sqlite
    const { db } = fixture
    await seedClaim(db, 'ws-existing-no-hd')

    const { id: userId } = await createGoogleUserThroughCallback(
      await getAuthContext(),
      {
        sub: 'google-sub-no-hd',
        email: 'alice@corp.com',
        email_verified: true,
        name: 'Alice',
      },
    )

    await expectUserWorkspaceMember(db, userId, 'ws-existing-no-hd', 'owner')
  })

  test('Google new hd creates a claim workspace and moves the user in the account hook', async () => {
    fixture = createD1BatchFixture({ sqlite: sqliteRef })
    sqliteRef.current = fixture.sqlite
    const { db } = fixture

    const { id: userId } = await createGoogleUserThroughCallback(
      await getAuthContext(),
      {
        sub: 'google-sub-new-hd',
        email: 'alice@newcorp.com',
        email_verified: true,
        hd: 'newcorp.com',
        name: 'Alice',
      },
    )

    const claim = await db
      .selectFrom('workspace_domain_claims')
      .select(['domain', 'workspace_id'])
      .where('domain', '=', 'newcorp.com')
      .executeTakeFirstOrThrow()
    await expectUserWorkspaceMember(db, userId, claim.workspace_id, 'owner')
    expect(claim.domain).toBe('newcorp.com')
    await expect(
      db
        .selectFrom('workspaces')
        .select(({ fn }) => fn.countAll<number>().as('count'))
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ count: 1 })
  })

  test('Google hd takes precedence over a different claimed email domain', async () => {
    fixture = createD1BatchFixture({ sqlite: sqliteRef })
    sqliteRef.current = fixture.sqlite
    const { db } = fixture
    await seedClaim(db, 'ws-email-domain', 'alias.example')
    await seedClaim(db, 'ws-hosted-domain', 'corp.com')

    const { id: userId } = await createGoogleUserThroughCallback(
      await getAuthContext(),
      {
        sub: 'google-sub-alias',
        email: 'alice@alias.example',
        email_verified: true,
        hd: 'corp.com',
        name: 'Alice',
      },
    )

    await expectUserWorkspaceMember(db, userId, 'ws-hosted-domain', 'owner')
  })

  test('Microsoft without an id token falls back to a claimed email domain', async () => {
    fixture = createD1BatchFixture({ sqlite: sqliteRef })
    sqliteRef.current = fixture.sqlite
    const { db } = fixture
    await seedClaim(db, 'ws-email-domain')
    const context = await getAuthContext()

    const userId = await runWithEndpointContext(
      {
        path: '/callback/:id',
        params: { id: 'microsoft' },
        context: context as any,
      },
      async () => {
        const user = await context.internalAdapter.createUser({
          email: 'alice@corp.com',
          emailVerified: true,
          name: 'Alice',
        })
        await context.internalAdapter.createAccount({
          userId: user.id,
          providerId: 'microsoft',
          accountId: 'microsoft-no-id-token',
        })
        return user.id
      },
    )

    await expectUserWorkspaceMember(db, userId, 'ws-email-domain', 'owner')
  })

  test('verified email code signup joins the claimed workspace', async () => {
    fixture = createD1BatchFixture({ sqlite: sqliteRef })
    sqliteRef.current = fixture.sqlite
    const { db } = fixture
    await seedClaim(db, 'ws-claimed')
    const context = await getAuthContext()

    const userId = await runWithEndpointContext(
      {
        path: '/sign-in/email-otp',
        params: {},
        context: context as any,
      },
      async () => {
        const user = await context.internalAdapter.createUser({
          email: 'viewer@corp.com',
          emailVerified: true,
          name: 'Viewer',
        })
        return user.id
      },
    )

    const user = await db
      .selectFrom('users')
      .select('workspace_id')
      .where('id', '=', userId)
      .executeTakeFirstOrThrow()
    expect(user.workspace_id).toBe('ws-claimed')
    await expectUserWorkspaceMember(db, userId, 'ws-claimed', 'owner')
    await expect(
      db
        .selectFrom('workspaces')
        .select('self_upload_enabled')
        .where('id', '=', 'ws-claimed')
        .executeTakeFirstOrThrow(),
    ).resolves.toEqual({ self_upload_enabled: 1 })
  })

  test('verified email signup avoids a legacy duplicate Microsoft claim workspace', async () => {
    fixture = createD1BatchFixture({ sqlite: sqliteRef })
    sqliteRef.current = fixture.sqlite
    const { db } = fixture
    await seedClaim(db, 'ws-duplicate')
    await db
      .updateTable('workspace_domain_claims')
      .set({
        source: 'microsoft_verified_domain',
        provider_tenant_id: 'tenant-1',
      })
      .where('domain', '=', 'corp.com')
      .execute()
    await db
      .insertInto('workspaces')
      .values({
        id: 'ws-tenant',
        hd: null,
        ms_tenant_id: 'tenant-1',
        name: 'corp.com',
        created_at: NOW,
        email_domain: 'corp.com',
        self_upload_enabled: 1,
      })
      .execute()
    const context = await getAuthContext()

    const userId = await runWithEndpointContext(
      {
        path: '/sign-in/email-otp',
        params: {},
        context: context as any,
      },
      async () => {
        const user = await context.internalAdapter.createUser({
          email: 'viewer@corp.com',
          emailVerified: true,
          name: 'Viewer',
        })
        return user.id
      },
    )

    await expectUserWorkspaceMember(db, userId, 'ws-tenant', 'owner')
    await expect(
      db
        .selectFrom('users')
        .select('id')
        .where('workspace_id', '=', 'ws-duplicate')
        .execute(),
    ).resolves.toEqual([])
  })

  test('Microsoft account update restores the avatar object on repeat sign-in', async () => {
    fixture = createD1BatchFixture({ sqlite: sqliteRef })
    sqliteRef.current = fixture.sqlite
    const context = await getAuthContext()
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockImplementation(
      async () =>
        new Response(new Uint8Array([1, 2, 3]), {
          status: 200,
          headers: { 'content-type': 'image/jpeg' },
        }),
    )
    bucketPutMock.mockReset().mockResolvedValue(undefined)
    bucketHeadMock.mockReset().mockResolvedValue(null)
    try {
      const { account, userId } = await runWithEndpointContext(
        {
          path: '/callback/:id',
          params: { id: 'microsoft' },
          context: context as any,
        },
        async () => {
          const user = await context.internalAdapter.createUser({
            email: 'avatar@example.com',
            emailVerified: true,
            name: 'Avatar User',
          })
          const createdAccount = await context.internalAdapter.createAccount({
            userId: user.id,
            providerId: 'microsoft',
            accountId: 'microsoft-avatar-account',
            idToken: createGoogleIdToken({
              tid: 'tenant-avatar',
              oid: 'object-avatar',
              email: 'avatar@example.com',
              email_verified: true,
            }),
            accessToken: 'initial-access-token',
          })
          return { account: createdAccount, userId: user.id }
        },
      )
      bucketPutMock.mockClear()
      fetchSpy.mockClear()

      await context.internalAdapter.updateAccount(account.id, {
        accessToken: 'fresh-access-token',
      })

      expect(fetchSpy).toHaveBeenCalledWith(
        'https://graph.microsoft.com/v1.0/me/photos/48x48/$value',
        expect.objectContaining({
          headers: { Authorization: 'Bearer fresh-access-token' },
        }),
      )
      expect(bucketPutMock).toHaveBeenCalledWith(
        expect.stringMatching(/^avatars\/.+\.jpg$/),
        expect.any(ArrayBuffer),
        { httpMetadata: { contentType: 'image/jpeg' } },
      )

      bucketHeadMock.mockResolvedValue({ key: 'existing-avatar' })
      bucketPutMock.mockClear()
      fetchSpy.mockClear()
      await context.internalAdapter.updateAccount(account.id, {
        accessToken: 'newer-access-token',
      })
      expect(fetchSpy).not.toHaveBeenCalled()
      expect(bucketPutMock).not.toHaveBeenCalled()

      await fixture.db
        .updateTable('users')
        .set({ image: null })
        .where('id', '=', userId)
        .execute()
      bucketHeadMock.mockResolvedValue(null)
      fetchSpy.mockClear()
      await context.internalAdapter.updateAccount(account.id, {
        accessToken: 'photo-less-access-token',
      })
      expect(fetchSpy).not.toHaveBeenCalled()
    } finally {
      fetchSpy.mockRestore()
    }
  })
})
