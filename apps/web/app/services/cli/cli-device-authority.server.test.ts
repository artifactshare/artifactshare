import type { DatabaseSync } from 'node:sqlite'
import type { Kysely } from 'kysely'
import { RouterContextProvider } from 'react-router'
import { userContext } from '~/middleware/context'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { seedSession, seedUser, seedWorkspace } from '~/test/db-seed-fixture'
import {
  createD1MockFromSqliteRef,
  createMigratedInMemoryDb,
} from '~/test/sqlite-fixture'
import type { DB } from '~/types/db'

const authHandlerMock = vi.hoisted(() => vi.fn())
const sessionUserMock = vi.hoisted(() => vi.fn())

vi.mock('~/services/auth/auth.server', () => ({
  handleAuthRequest: authHandlerMock,
  getSessionUser: sessionUserMock,
}))

const sqliteRef = vi.hoisted(() => ({
  current: null as DatabaseSync | null,
}))

const attachHook = vi.hoisted(() => ({ callback: null as null | (() => void) }))
vi.mock('cloudflare:workers', () => {
  const database = createD1MockFromSqliteRef(sqliteRef)
  return {
    env: {
      BETTER_AUTH_URL: 'https://example.com',
      DB: {
        ...database,
        batch: async (statements: Parameters<typeof database.batch>[0]) => {
          const hook = attachHook.callback
          attachHook.callback = null
          hook?.()
          return database.batch(statements)
        },
      },
    },
  }
})

const {
  isPublisherDeviceApproval,
  attachAgentBootstrapAuthority,
  attachPublisherBootstrapAuthority,
  loadPublisherApprovalContext,
  selectPublisherApprovalClient,
  loadAgentApprovalContext,
  loadDeviceAuthorizationIntent,
  readDeviceAuthorizationIntent,
  selectAgentApprovalProject,
  storeDeviceAuthorizationIntent,
} = await import('./cli-device-authority.server')

const { action, loader } = await import('~/routes/api.auth.$')
const { loader: approvalContextLoader } =
  await import('~/routes/api.cli.device-approval')

describe('CLI device authorization intent', () => {
  let sqlite: DatabaseSync
  let db: Kysely<DB>

  beforeEach(() => {
    attachHook.callback = null
    authHandlerMock.mockReset()
    sessionUserMock.mockReset()
    sessionUserMock.mockResolvedValue({
      id: 'u1',
      workspaceId: 'ws1',
      email: 'u1@example.com',
    })
    const fixture = createMigratedInMemoryDb()
    sqlite = fixture.sqlite
    db = fixture.db
    sqliteRef.current = sqlite
    seedWorkspace(sqlite)
    seedUser(sqlite, 'u1')
    sqlite
      .prepare(
        `INSERT INTO artifact_containers (
          id, workspace_id, kind, owner_user_id, created_by_id, name,
          base_visibility, created_at, updated_at
        ) VALUES ('project-1', 'ws1', 'project', 'u1', 'u1', 'Agent output',
          'workspace',
          '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z')`,
      )
      .run()
    sqlite
      .prepare(
        `INSERT INTO deviceCode (
          id, deviceCode, userCode, userId, expiresAt, status, clientId
        ) VALUES ('dc1', 'device-1', 'ABCD1234', 'u1',
          '2099-01-01T00:00:00.000Z', 'pending', 'artifactshare-cli')`,
      )
      .run()
  })

  afterEach(async () => {
    await db.destroy()
    sqliteRef.current = null
  })

  test.each(['publisher', 'agent', 'unrestricted'] as const)(
    'expired verification maps publisher to 410 and preserves %s behavior',
    async (preset) => {
      await db
        .updateTable('deviceCode')
        .set({
          preset,
          deviceName: 'Dashboard',
          expiresAt: '2000-01-01T00:00:00.000Z',
        })
        .where('id', '=', 'dc1')
        .execute()
      authHandlerMock.mockResolvedValue(
        Response.json(
          { error: 'expired_token', error_description: 'User code expired' },
          { status: 400, headers: { 'Cache-Control': 'no-store' } },
        ),
      )
      const response = await loader({
        request: new Request(
          'https://example.test/ja/api/auth/device?user_code=WRONG',
        ),
        url: new URL(
          'https://example.test/api/auth/device?user_code=ABCD-1234',
        ),
      } as never)
      expect(response.status).toBe(preset === 'publisher' ? 410 : 400)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(await response.json()).toEqual({
        error: 'expired_token',
        error_description: 'User code expired',
      })
    },
  )

  function deviceRequest(
    endpoint: string,
    payload: Record<string, unknown>,
    encoding = 'application/json',
  ) {
    return new Request(`https://example.test/api/auth/device/${endpoint}`, {
      method: 'POST',
      headers: { 'Content-Type': `${encoding}; charset=UTF-8` },
      body:
        encoding === 'application/x-www-form-urlencoded'
          ? new URLSearchParams(
              Object.entries(payload).map(([key, value]) => [
                key,
                String(value),
              ]),
            )
          : JSON.stringify(payload),
    })
  }

  function runAction(request: Request) {
    return action({ request, url: new URL(request.url) } as Parameters<
      typeof action
    >[0])
  }

  async function exchangeDeviceToken(
    preset: string | null,
    encoding = 'application/json',
  ) {
    sqlite.exec('PRAGMA ignore_check_constraints = ON')
    try {
      sqlite
        .prepare(
          "UPDATE deviceCode SET preset = ?, selectedProjectId = CASE WHEN ? = 'publisher' THEN NULL ELSE 'project-1' END WHERE id = 'dc1'",
        )
        .run(preset, preset)
    } finally {
      sqlite.exec('PRAGMA ignore_check_constraints = OFF')
    }
    authHandlerMock.mockImplementation(async () => {
      sqlite
        .prepare(
          `INSERT INTO sessions (
            id, user_id, token, expires_at, user_agent, created_at, updated_at
          ) VALUES ('s1', 'u1', 'session-1', '2099-01-01T00:00:00.000Z',
            'artifactshare-cli-device', '2026-01-01T00:00:00.000Z',
            '2026-01-01T00:00:00.000Z')`,
        )
        .run()
      return Response.json({ access_token: 'session-1' })
    })
    return runAction(
      deviceRequest('token', { device_code: 'device-1' }, encoding),
    )
  }

  describe.each(['application/json', 'application/x-www-form-urlencoded'])(
    'device endpoint body validation (%s)',
    (encoding) => {
      test.each(['publisher', 'agent', 'unrestricted'])(
        'stores the requested %s intent before returning a device code',
        async (preset) => {
          authHandlerMock.mockResolvedValue(
            Response.json({ device_code: 'device-1' }),
          )
          const response = await runAction(
            deviceRequest(
              'code',
              { preset, device_name: 'Dashboard' },
              encoding,
            ),
          )
          expect(response.status).toBe(200)
          expect(authHandlerMock).toHaveBeenCalledOnce()
          expect(await loadDeviceAuthorizationIntent('device-1')).toMatchObject(
            {
              preset,
              deviceName: 'Dashboard',
            },
          )
          // Inspection must leave the original body available to the handler.
          const delegated = authHandlerMock.mock.calls[0]![0] as Request
          expect(await delegated.text()).toContain('Dashboard')
        },
      )

      test.each([
        { preset: 'publisher' },
        { preset: 'publisher', device_name: '<script>' },
        {
          preset: 'publisher',
          device_name: 'Dashboard',
          project_selector: 'project-1',
        },
        { preset: 'unknown' },
      ])(
        'rejects invalid code intent %j without delegation',
        async (payload) => {
          const before = sqlite.prepare('SELECT * FROM deviceCode').all()
          authHandlerMock.mockResolvedValue(
            Response.json({ device_code: 'device-1' }),
          )
          const response = await runAction(
            deviceRequest('code', payload, encoding),
          )
          expect(response.status).toBe(400)
          expect(authHandlerMock).not.toHaveBeenCalled()
          expect(sqlite.prepare('SELECT * FROM deviceCode').all()).toEqual(
            before,
          )
        },
      )

      test('rejects publisher approval without an explicit client choice', async () => {
        await storeDeviceAuthorizationIntent('device-1', {
          preset: 'publisher',
          deviceName: 'Dashboard',
          projectSelector: null,
        })
        const before = sqlite.prepare('SELECT * FROM deviceCode').all()
        authHandlerMock.mockResolvedValue(Response.json({ success: true }))
        const response = await runAction(
          deviceRequest('approve', { userCode: 'ABCD1234' }, encoding),
        )
        expect(response.status).toBe(400)
        expect(authHandlerMock).not.toHaveBeenCalled()
        expect(sqlite.prepare('SELECT * FROM deviceCode').all()).toEqual(before)
        expect(sqlite.prepare('SELECT * FROM publisher_clients').all()).toEqual(
          [],
        )
      })

      test('binds an agent project before delegating approval', async () => {
        await storeDeviceAuthorizationIntent('device-1', {
          preset: 'agent',
          deviceName: 'Codex',
          projectSelector: null,
        })
        authHandlerMock.mockResolvedValue(Response.json({ success: true }))
        const response = await runAction(
          deviceRequest(
            'approve',
            { userCode: 'ABCD1234', project_id: 'project-1' },
            encoding,
          ),
        )
        expect(response.status).toBe(200)
        expect(authHandlerMock).toHaveBeenCalledOnce()
        expect(await loadDeviceAuthorizationIntent('device-1')).toMatchObject({
          selectedProjectId: 'project-1',
        })
      })

      test.each(['agent', 'unrestricted'])(
        'preserves %s token exchange',
        async (preset) => {
          const response = await exchangeDeviceToken(preset, encoding)
          expect(response.status).toBe(200)
          expect(sqlite.prepare('SELECT token FROM sessions').get()).toEqual({
            token: 'session-1',
          })
          expect(
            sqlite.prepare('SELECT preset FROM cli_session_authorities').get(),
          ).toEqual(preset === 'agent' ? { preset: 'agent' } : undefined)
        },
      )

      test.each([true, false])(
        'publisher token exchange enforces bootstrap attachment (approved: %s)',
        async (approved) => {
          await storeDeviceAuthorizationIntent('device-1', {
            preset: 'publisher',
            deviceName: 'Dashboard',
            projectSelector: null,
          })
          if (approved) {
            expect(
              await selectPublisherApprovalClient({
                userCode: 'ABCD1234',
                userId: 'u1',
                workspaceId: 'ws1',
                choice: { mode: 'create-new' },
              }),
            ).toBe(true)
          }
          const intent = await loadDeviceAuthorizationIntent('device-1')
          const response = await exchangeDeviceToken('publisher', encoding)
          expect(response.status).toBe(approved ? 200 : 400)
          expect(authHandlerMock).toHaveBeenCalledOnce()
          expect(sqlite.prepare('SELECT token FROM sessions').all()).toEqual(
            approved ? [{ token: 'session-1' }] : [],
          )
          expect(
            sqlite
              .prepare(
                'SELECT preset, publisher_client_id FROM cli_session_authorities',
              )
              .all(),
          ).toEqual(
            approved
              ? [
                  {
                    preset: 'publisher',
                    publisher_client_id: intent!.selectedPublisherClientId,
                  },
                ]
              : [],
          )
        },
      )
    },
  )

  test('uses the last repeated form field for authorization, like the auth handler', async () => {
    authHandlerMock.mockResolvedValue(
      Response.json({ device_code: 'device-1' }),
    )
    const response = await runAction(
      new Request('https://example.test/api/auth/device/code', {
        method: 'POST',
        body: new URLSearchParams([
          ['preset', 'unrestricted'],
          ['preset', 'publisher'],
          ['device_name', 'Dashboard'],
        ]),
      }),
    )
    expect(response.status).toBe(200)
    expect(await loadDeviceAuthorizationIntent('device-1')).toMatchObject({
      preset: 'publisher',
      deviceName: 'Dashboard',
    })
  })

  test('validates a publisher choice as an object, without coercing form strings', async () => {
    await storeDeviceAuthorizationIntent('device-1', {
      preset: 'publisher',
      deviceName: 'Dashboard',
      projectSelector: null,
    })
    authHandlerMock.mockResolvedValue(Response.json({ success: true }))
    const response = await runAction(
      deviceRequest(
        'approve',
        {
          userCode: 'ABCD1234',
          publisher: JSON.stringify({ mode: 'create-new' }),
        },
        'application/x-www-form-urlencoded',
      ),
    )
    expect(response.status).toBe(400)
    expect(authHandlerMock).not.toHaveBeenCalled()
    expect(sqlite.prepare('SELECT * FROM publisher_clients').all()).toEqual([])

    const approved = await runAction(
      deviceRequest('approve', {
        userCode: 'ABCD1234',
        publisher: { mode: 'create-new' },
      }),
    )
    expect(approved.status).toBe(200)
    expect(authHandlerMock).toHaveBeenCalledOnce()
    const client = sqlite
      .prepare('SELECT id, name FROM publisher_clients')
      .get()
    expect(client).toEqual({ id: expect.any(String), name: 'Dashboard' })
    expect(await loadDeviceAuthorizationIntent('device-1')).toMatchObject({
      selectedPublisherClientId: client!.id,
    })
  })

  test.each(['code', 'approve', 'token'])(
    'rejects unsupported and malformed bodies at /device/%s before delegation',
    async (endpoint) => {
      await storeDeviceAuthorizationIntent('device-1', {
        preset: 'publisher',
        deviceName: 'Dashboard',
        projectSelector: null,
      })
      const before = sqlite.prepare('SELECT * FROM deviceCode').all()
      authHandlerMock.mockResolvedValue(Response.json({ success: true }))
      const payload = JSON.stringify({
        preset: 'publisher',
        device_name: 'Dashboard',
        userCode: 'ABCD1234',
        device_code: 'device-1',
      })
      for (const contentType of [
        null,
        'text/plain',
        'multipart/form-data',
        'application/octet-stream',
      ]) {
        const response = await runAction(
          new Request(`https://example.test/api/auth/device/${endpoint}`, {
            method: 'POST',
            headers: contentType ? { 'Content-Type': contentType } : {},
            body: new TextEncoder().encode(payload),
          }),
        )
        expect(response.status).toBe(415)
        expect(response.headers.get('Cache-Control')).toBe('no-store')
      }
      for (const body of ['{', 'null', '[]', '"text"']) {
        const response = await runAction(
          new Request(`https://example.test/api/auth/device/${endpoint}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body,
          }),
        )
        expect(response.status).toBe(400)
      }
      expect(authHandlerMock).not.toHaveBeenCalled()
      expect(sqlite.prepare('SELECT * FROM deviceCode').all()).toEqual(before)
      expect(sqlite.prepare('SELECT * FROM publisher_clients').all()).toEqual(
        [],
      )
      expect(sqlite.prepare('SELECT * FROM sessions').all()).toEqual([])
    },
  )

  test.each(['publisher', 'agent'] as const)(
    'dash-formatted %s approval enforces and stores the explicit choice',
    async (preset) => {
      await storeDeviceAuthorizationIntent('device-1', {
        preset,
        deviceName: 'Dashboard',
        projectSelector: null,
      })
      const before = sqlite.prepare('SELECT * FROM deviceCode').all()
      const rejected = await runAction(
        deviceRequest('approve', { userCode: 'ABCD-1234' }),
      )
      expect(rejected.status).toBe(400)
      expect(authHandlerMock).not.toHaveBeenCalled()
      expect(sqlite.prepare('SELECT * FROM deviceCode').all()).toEqual(before)
      expect(sqlite.prepare('SELECT * FROM publisher_clients').all()).toEqual(
        [],
      )

      authHandlerMock.mockResolvedValue(Response.json({ success: true }))
      const approved = await runAction(
        deviceRequest('approve', {
          userCode: 'ABCD-1234',
          ...(preset === 'publisher'
            ? { publisher: { mode: 'create-new' } }
            : { project_id: 'project-1' }),
        }),
      )
      expect(approved.status).toBe(200)
      expect(authHandlerMock).toHaveBeenCalledOnce()
      const intent = await loadDeviceAuthorizationIntent('device-1')
      if (preset === 'publisher') {
        expect(intent?.selectedPublisherClientId).toEqual(expect.any(String))
        expect(
          sqlite
            .prepare(
              'SELECT id, user_id, workspace_id, name FROM publisher_clients',
            )
            .get(),
        ).toEqual({
          id: intent?.selectedPublisherClientId,
          user_id: 'u1',
          workspace_id: 'ws1',
          name: 'Dashboard',
        })
      } else {
        expect(intent?.selectedProjectId).toBe('project-1')
      }
    },
  )

  test('publisher attachment failure revokes the token and names the publisher authorization', async () => {
    const response = await exchangeDeviceToken('publisher')
    expect(response.status).toBe(400)
    expect(await response.json()).toEqual({
      error: 'invalid_grant',
      error_description: 'Publisher authorization is incomplete',
    })
    expect(sqlite.prepare('SELECT * FROM sessions').all()).toEqual([])
    expect(
      sqlite.prepare('SELECT * FROM cli_session_authorities').all(),
    ).toEqual([])
  })

  test.each([null, 'unrestricted', 'publisher', 'agent'])(
    'approval context requires a live owned request after verification (%s)',
    async (preset) => {
      sqlite
        .prepare('UPDATE deviceCode SET preset = ?, deviceName = ?')
        .run(preset, 'Dashboard')
      const context = new RouterContextProvider()
      context.set(userContext, {
        id: 'u1',
        workspaceId: 'ws1',
        email: 'u1@example.com',
      } as never)
      const request = new Request(
        'https://example.test/api/cli/device-approval?user_code=ABCD1234',
      )
      const readContext = () =>
        approvalContextLoader({ context, request } as never)
      const healthy = await readContext()
      expect(healthy.status).toBe(200)
      const body = await healthy.json()
      if (preset === 'publisher')
        expect(body).toMatchObject({
          publisherApproval: { preset: 'publisher' },
        })
      else if (preset === 'agent')
        expect(body).toMatchObject({ agentApproval: { preset: 'agent' } })
      else expect(body).toEqual({ agentApproval: null })

      // Verification succeeded before the row was consumed or removed.
      authHandlerMock.mockResolvedValue(Response.json({ status: 'pending' }))
      const verified = await loader({
        request,
        url: new URL('https://example.test/api/auth/device?user_code=ABCD1234'),
      } as never)
      expect(await verified.json()).toEqual({ status: 'pending' })
      for (const change of [
        'UPDATE deviceCode SET userId = NULL',
        "UPDATE deviceCode SET userId = 'u1', status = 'approved'",
        "UPDATE deviceCode SET status = 'pending', expiresAt = '2000-01-01T00:00:00.000Z'",
        'DELETE FROM deviceCode',
      ]) {
        sqlite.exec(change)
        const unavailable = await readContext()
        expect(unavailable.status).toBe(503)
        expect(unavailable.headers.get('Cache-Control')).toBe(
          'private, no-store',
        )
        expect(await unavailable.text()).toBe('')
      }
    },
  )

  test('publisher context fallback recognizes only the requesting owner', async () => {
    await storeDeviceAuthorizationIntent('device-1', {
      preset: 'publisher',
      deviceName: 'Dashboard',
      projectSelector: null,
    })
    expect(await isPublisherDeviceApproval('ABCD1234', 'u1')).toBe(true)
    expect(await isPublisherDeviceApproval('ABCD1234', 'u2')).toBe(false)
    expect(await isPublisherDeviceApproval('UNKNOWN1', 'u2')).toBe(false)
  })

  test.each([
    ['Artifact Share Meetings Danas PC', 'artifactshare-meetings'],
    ['議事録アプリ Danas PC', 'artifactshare-meetings'],
    ['Artifact Share Meetingsの集計', null],
    ['Dashboard', null],
  ])('a new publisher named %s belongs to app %s', async (name, appId) => {
    await storeDeviceAuthorizationIntent('device-1', {
      preset: 'publisher',
      deviceName: name,
      projectSelector: null,
    })
    await selectPublisherApprovalClient({
      userCode: 'ABCD1234',
      userId: 'u1',
      workspaceId: 'ws1',
      choice: { mode: 'create-new' },
    })
    expect(
      sqlite.prepare('SELECT name, app_id FROM publisher_clients').all(),
    ).toEqual([{ name, app_id: appId }])
  })

  test('publisher approval creates a stable owned identity and only explicit continuation reuses it', async () => {
    await storeDeviceAuthorizationIntent('device-1', {
      preset: 'publisher',
      deviceName: 'Dashboard',
      projectSelector: null,
    })
    expect(await loadPublisherApprovalContext('ABCD1234', 'u1', 'ws1')).toEqual(
      { preset: 'publisher', requestedName: 'Dashboard', clients: [] },
    )
    expect(
      await selectPublisherApprovalClient({
        userCode: 'ABCD1234',
        userId: 'u1',
        workspaceId: 'ws1',
        choice: { mode: 'create-new' },
      }),
    ).toBe(true)
    const intent = await loadDeviceAuthorizationIntent('device-1')
    expect(intent?.selectedPublisherClientId).toBeTruthy()
    const clientId = intent!.selectedPublisherClientId!
    // A second approval cannot replace the already selected identity.
    expect(
      await selectPublisherApprovalClient({
        userCode: 'ABCD1234',
        userId: 'u1',
        workspaceId: 'ws1',
        choice: { mode: 'create-new' },
      }),
    ).toBe(false)
    sqlite.exec(`UPDATE deviceCode SET selectedPublisherClientId = NULL`)
    expect(
      await selectPublisherApprovalClient({
        userCode: 'ABCD1234',
        userId: 'u1',
        workspaceId: 'ws1',
        choice: { mode: 'create-new' },
      }),
    ).toBe(false)
    expect(
      await selectPublisherApprovalClient({
        userCode: 'ABCD1234',
        userId: 'u1',
        workspaceId: 'ws1',
        choice: { mode: 'continue-existing', client_id: clientId },
      }),
    ).toBe(true)
    expect(
      (await loadDeviceAuthorizationIntent('device-1'))
        ?.selectedPublisherClientId,
    ).toBe(clientId)
    sqlite.exec(
      `INSERT INTO sessions (id, user_id, token, expires_at, created_at, updated_at) VALUES ('publisher-session', 'u1', 'publisher-token', '2099-01-01', '2026-01-01', '2026-01-01')`,
    )
    expect(
      await attachPublisherBootstrapAuthority(
        'publisher-token',
        (await loadDeviceAuthorizationIntent('device-1'))!,
      ),
    ).toBe(true)
    expect(
      sqlite
        .prepare(
          'SELECT preset, publisher_client_id, bearer_only FROM cli_session_authorities',
        )
        .get(),
    ).toEqual({
      preset: 'publisher',
      publisher_client_id: clientId,
      bearer_only: 1,
    })
  })
  test.each(['foreign-user', 'foreign-workspace', 'expired', 'forged-mode'])(
    'rejects publisher selection for %s without binding a client',
    async (mode) => {
      await storeDeviceAuthorizationIntent('device-1', {
        preset: 'publisher',
        deviceName: 'Dashboard',
        projectSelector: null,
      })
      seedUser(sqlite, 'u2')
      sqlite.exec(
        `INSERT INTO publisher_clients (id, user_id, workspace_id, name, created_at) VALUES ('foreign-client', 'u2', 'ws1', 'Dashboard', '2026-01-01')`,
      )
      if (mode === 'expired')
        sqlite.exec(`UPDATE deviceCode SET expiresAt = '2000-01-01'`)
      expect(
        await selectPublisherApprovalClient({
          userCode: 'ABCD1234',
          userId: 'u1',
          workspaceId: mode === 'foreign-workspace' ? 'ws2' : 'ws1',
          choice: {
            mode: mode === 'forged-mode' ? 'anything' : 'continue-existing',
            client_id: 'foreign-client',
          },
        }),
      ).toBe(false)
      expect(
        (await loadDeviceAuthorizationIntent('device-1'))
          ?.selectedPublisherClientId,
      ).toBeNull()
      expect(
        sqlite.prepare('SELECT COUNT(*) AS count FROM publisher_clients').get(),
      ).toEqual({ count: 1 })
    },
  )

  test.each(['unknown', ''])(
    'revokes the issued session for an unknown stored device preset %j',
    async (preset) => {
      const response = await exchangeDeviceToken(preset)

      expect(authHandlerMock).toHaveBeenCalledOnce()
      expect(response.status).toBe(400)
      expect(response.headers.get('Cache-Control')).toBe('no-store')
      expect(await response.json()).toEqual({
        error: 'invalid_grant',
        error_description: 'Agent authorization is incomplete',
      })
      for (const table of [
        'sessions',
        'cli_session_authorities',
        'agent_profiles',
      ]) {
        expect(
          sqlite.prepare(`SELECT COUNT(*) AS count FROM ${table}`).get(),
        ).toEqual({
          count: 0,
        })
      }
    },
  )

  test.each([null, 'unrestricted', 'agent'])(
    'preserves device token exchange for preset %j',
    async (preset) => {
      const response = await exchangeDeviceToken(preset)

      expect(response.status).toBe(200)
      expect(await response.json()).toEqual({ access_token: 'session-1' })
      expect(sqlite.prepare('SELECT token FROM sessions').get()).toEqual({
        token: 'session-1',
      })
      const authority = sqlite
        .prepare('SELECT kind, preset FROM cli_session_authorities')
        .get()
      expect(authority).toEqual(
        preset === 'agent' ? { kind: 'bootstrap', preset: 'agent' } : undefined,
      )
    },
  )

  test('validates and stores an agent intent', async () => {
    const intent = readDeviceAuthorizationIntent({
      preset: 'agent',
      device_name: ' Codex ',
    })
    expect(intent).toEqual({
      preset: 'agent',
      deviceName: 'Codex',
      projectSelector: null,
    })
    await storeDeviceAuthorizationIntent('device-1', intent!)
    await expect(loadDeviceAuthorizationIntent('device-1')).resolves.toEqual({
      preset: 'agent',
      deviceName: 'Codex',
      projectSelector: null,
      selectedProjectId: null,
    })
  })

  test('validates a bounded agent project selector and rejects unrestricted pairing', () => {
    const selector = '界'.repeat(120)
    expect(
      readDeviceAuthorizationIntent({
        preset: 'agent',
        project_selector: `  ${selector}  `,
      }),
    ).toMatchObject({ projectSelector: selector })
    expect(
      readDeviceAuthorizationIntent({
        preset: 'agent',
        project_selector: '界'.repeat(121),
      }),
    ).toBeNull()
    expect(
      readDeviceAuthorizationIntent({
        preset: 'unrestricted',
        project_selector: 'Agent output',
      }),
    ).toBeNull()
  })

  test('a pending claim move keeps the destination project unavailable to the bearer session', async () => {
    seedUser(sqlite, 'mover')
    seedSession(sqlite, 'mover', 'pending-mover')
    sqlite.exec(`
      INSERT INTO workspaces (id, name, created_at, self_upload_enabled, link_expiry_max_days)
      VALUES ('personal', 'mover@example.com''s workspace', '2025', 0, NULL);
      UPDATE users SET workspace_id = 'personal' WHERE id = 'mover';
      INSERT INTO workspace_domain_claims (domain, workspace_id, source, created_at, updated_at)
      VALUES ('example.com','ws1','google_hd','2025','2025');
    `)
    await storeDeviceAuthorizationIntent('device-1', {
      preset: 'agent',
      deviceName: 'Codex',
      projectSelector: 'project-1',
    })
    expect(
      await loadAgentApprovalContext('ABCD1234', 'u1', 'ws1', 'u1@example.com'),
    ).toMatchObject({
      fixedProject: { id: 'project-1' },
      fixedProjectError: false,
    })
    sqlite.exec("UPDATE deviceCode SET userId = 'mover' WHERE id = 'dc1'")
    const auth = await vi.importActual<
      typeof import('~/services/auth/auth.server')
    >('../auth/auth.server')
    const request = new Request('https://example.test/device', {
      headers: { Authorization: 'Bearer pending-mover' },
    })
    const memberships = sqlite.prepare(
      'SELECT * FROM workspace_members ORDER BY workspace_id, user_id',
    )
    const before = memberships.all()
    const session = await auth.getSessionUserFromBearer(request)
    if (!session) throw new Error('Expected a signed-in device user')
    expect(session.workspaceId).toBe('personal')
    expect(
      await loadAgentApprovalContext(
        'ABCD1234',
        session.id,
        session.workspaceId,
        session.email,
      ),
    ).toMatchObject({
      fixedProject: null,
      fixedProjectError: true,
    })
    expect(memberships.all()).toEqual(before)
  })

  test('resolves a fixed project by name and treats an existing invalid id as terminal', async () => {
    await storeDeviceAuthorizationIntent('device-1', {
      preset: 'agent',
      deviceName: 'Codex',
      projectSelector: 'agent OUTPUT',
    })
    await expect(
      loadAgentApprovalContext('ABCD1234', 'u1', 'ws1', 'u1@example.com'),
    ).resolves.toMatchObject({
      fixedProjectError: false,
      fixedProject: { id: 'project-1', name: 'Agent output' },
    })
    sqlite
      .prepare(
        `INSERT INTO artifact_containers (
          id, workspace_id, kind, owner_user_id, created_by_id, name,
          base_visibility, created_at, updated_at
        ) VALUES ('project-2', 'ws1', 'project', 'u1', 'u1', 'Other',
          'workspace', '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z')`,
      )
      .run()
    await expect(
      selectAgentApprovalProject({
        userCode: 'ABCD1234',
        userId: 'u1',
        workspaceId: 'ws1',
        email: 'u1@example.com',
        projectId: 'project-2',
      }),
    ).resolves.toBe(false)

    sqlite
      .prepare(
        `INSERT INTO artifact_containers (
          id, workspace_id, kind, owner_user_id, created_by_id, name,
          base_visibility, archived_at, created_at, updated_at
        ) VALUES ('Agent output', 'ws1', 'project', 'u1', 'u1', 'Archived',
          'workspace', '2026-01-02T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z', '2026-01-02T00:00:00.000Z')`,
      )
      .run()
    await storeDeviceAuthorizationIntent('device-1', {
      preset: 'agent',
      deviceName: 'Codex',
      projectSelector: 'Agent output',
    })
    await expect(
      loadAgentApprovalContext('ABCD1234', 'u1', 'ws1', 'u1@example.com'),
    ).resolves.toMatchObject({
      fixedProject: null,
      fixedProjectError: true,
    })
  })

  test.each(['allowed', 'unverify', 'downgrade', 'revoke'] as const)(
    'bootstrap attach rechecks permission inside the commit: %s',
    async (change) => {
      sqlite
        .prepare("UPDATE artifact_containers SET base_visibility = 'private'")
        .run()
      sqlite
        .prepare("UPDATE users SET email_verified = 1 WHERE id = 'u1'")
        .run()
      sqlite
        .prepare(
          "INSERT INTO project_share_defaults (id, project_container_id, email, role, created_by_id, created_at, updated_at) VALUES ('grant', 'project-1', 'u1@example.com', 'contributor', 'u1', '2026-01-01', '2026-01-01')",
        )
        .run()
      sqlite
        .prepare(
          "INSERT INTO sessions (id, user_id, token, expires_at, created_at, updated_at) VALUES ('s1', 'u1', 'session-1', '2099-01-01', '2026-01-01', '2026-01-01')",
        )
        .run()
      attachHook.callback = () => {
        if (change === 'unverify')
          sqlite
            .prepare("UPDATE users SET email_verified = 0 WHERE id = 'u1'")
            .run()
        if (change === 'downgrade')
          sqlite
            .prepare("UPDATE project_share_defaults SET role = 'viewer'")
            .run()
        if (change === 'revoke')
          sqlite.prepare('DELETE FROM project_share_defaults').run()
      }
      const result = await attachAgentBootstrapAuthority('session-1', {
        preset: 'agent',
        deviceName: 'Agent',
        projectSelector: null,
        selectedProjectId: 'project-1',
      })
      expect(attachHook.callback).toBeNull()
      expect(result).toBe(change === 'allowed')
      expect(
        sqlite
          .prepare('SELECT count(*) AS n FROM cli_session_authorities')
          .get(),
      ).toEqual({ n: change === 'allowed' ? 1 : 0 })
      expect(
        sqlite.prepare('SELECT count(*) AS n FROM agent_profiles').get(),
      ).toEqual({ n: change === 'allowed' ? 1 : 0 })
    },
  )

  test.each([
    'creator',
    'admin',
    'contributor',
    'manager',
    'unverified',
    'viewer',
    'revoked',
  ])(
    'private agent selection and bootstrap require a live grant: %s',
    async (state) => {
      sqlite
        .prepare(
          "UPDATE artifact_containers SET base_visibility = 'private' WHERE id = 'project-1'",
        )
        .run()
      sqlite
        .prepare("UPDATE users SET email_verified = ? WHERE id = 'u1'")
        .run(state === 'unverified' ? 0 : 1)
      if (state === 'admin') {
        sqlite
          .prepare(
            "UPDATE artifact_containers SET created_by_id = NULL WHERE id = 'project-1'",
          )
          .run()
        sqlite
          .prepare("UPDATE workspaces SET plan = 'team' WHERE id = 'ws1'")
          .run()
        sqlite
          .prepare(
            "INSERT INTO workspace_members (workspace_id, user_id, role, status, created_at, updated_at) VALUES ('ws1', 'u1', 'admin', 'active', '2026-01-01', '2026-01-01')",
          )
          .run()
      }
      if (!['creator', 'admin', 'revoked'].includes(state))
        sqlite
          .prepare(
            "INSERT INTO project_share_defaults (id, project_container_id, email, role, created_by_id, created_at, updated_at) VALUES ('grant', 'project-1', 'u1@example.com', ?, 'u1', '2026-01-01', '2026-01-01')",
          )
          .run(
            state === 'viewer'
              ? 'viewer'
              : state === 'manager'
                ? 'manager'
                : 'contributor',
          )
      const allowed = state === 'contributor' || state === 'manager'
      await storeDeviceAuthorizationIntent('device-1', {
        preset: 'agent',
        deviceName: 'Agent',
        projectSelector: 'project-1',
      })
      expect(
        (
          await loadAgentApprovalContext(
            'ABCD1234',
            'u1',
            'ws1',
            'u1@example.com',
          )
        )?.fixedProject?.id ?? null,
      ).toBe(allowed ? 'project-1' : null)
      await storeDeviceAuthorizationIntent('device-1', {
        preset: 'agent',
        deviceName: 'Agent',
        projectSelector: null,
      })
      expect(
        await selectAgentApprovalProject({
          userCode: 'ABCD1234',
          userId: 'u1',
          workspaceId: 'ws1',
          email: 'u1@example.com',
          projectId: 'project-1',
        }),
      ).toBe(allowed)
      sqlite
        .prepare(
          "INSERT INTO sessions (id, user_id, token, expires_at, created_at, updated_at) VALUES ('s1', 'u1', 'session-1', '2099-01-01', '2026-01-01', '2026-01-01')",
        )
        .run()
      expect(
        await attachAgentBootstrapAuthority('session-1', {
          preset: 'agent',
          deviceName: 'Agent',
          projectSelector: null,
          selectedProjectId: 'project-1',
        }),
      ).toBe(allowed)
      expect(
        sqlite
          .prepare('SELECT count(*) AS n FROM cli_session_authorities')
          .get(),
      ).toEqual({ n: allowed ? 1 : 0 })
    },
  )

  test('binds the selected project and creates a short-lived bootstrap', async () => {
    await storeDeviceAuthorizationIntent('device-1', {
      preset: 'agent',
      deviceName: 'Codex',
      projectSelector: null,
    })
    await expect(
      selectAgentApprovalProject({
        userCode: 'ABCD1234',
        userId: 'u1',
        workspaceId: 'ws1',
        email: 'user@example.com',
        projectId: 'project-1',
      }),
    ).resolves.toBe(true)
    sqlite
      .prepare(
        `INSERT INTO sessions (
          id, user_id, token, expires_at, user_agent, created_at, updated_at
        ) VALUES ('s1', 'u1', 'session-1', '2099-01-01T00:00:00.000Z',
          'artifactshare-cli-device', '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z')`,
      )
      .run()
    const intent = await loadDeviceAuthorizationIntent('device-1')
    await expect(
      attachAgentBootstrapAuthority('session-1', intent!),
    ).resolves.toBe(true)
    const authority = sqlite
      .prepare(
        `SELECT preset, project_id, agent_profile_id, kind
           FROM cli_session_authorities WHERE session_id = 's1'`,
      )
      .get()
    expect(authority).toMatchObject({
      preset: 'agent',
      project_id: 'project-1',
      kind: 'bootstrap',
    })
    expect(authority?.agent_profile_id).toEqual(expect.any(String))

    sqlite
      .prepare(
        `INSERT INTO sessions (
          id, user_id, token, expires_at, user_agent, created_at, updated_at
        ) VALUES ('s2', 'u1', 'session-2', '2099-01-01T00:00:00.000Z',
          'artifactshare-cli-device', '2026-01-01T00:00:00.000Z',
          '2026-01-01T00:00:00.000Z')`,
      )
      .run()
    await expect(
      attachAgentBootstrapAuthority('session-2', intent!),
    ).resolves.toBe(true)
    expect(
      sqlite
        .prepare(
          `SELECT COUNT(*) AS count,
                  COUNT(DISTINCT agent_profile_id) AS profile_count
             FROM cli_session_authorities`,
        )
        .get(),
    ).toEqual({ count: 2, profile_count: 1 })
  })

  test('shows only publishable projects and binds only for the claiming user', async () => {
    await storeDeviceAuthorizationIntent('device-1', {
      preset: 'agent',
      deviceName: 'Codex',
      projectSelector: null,
    })
    await expect(
      loadAgentApprovalContext('ABCD1234', 'u1', 'ws1', 'u1@example.com'),
    ).resolves.toMatchObject({})
    await expect(
      selectAgentApprovalProject({
        userCode: 'ABCD1234',
        userId: 'other-user',
        workspaceId: 'ws1',
        email: 'u1@example.com',
        projectId: 'project-1',
      }),
    ).resolves.toBe(false)
    sqlite
      .prepare(
        "UPDATE artifact_containers SET base_visibility = 'private' WHERE id = 'project-1'",
      )
      .run()
    await expect(
      loadAgentApprovalContext('ABCD1234', 'u1', 'ws1', 'u1@example.com'),
    ).resolves.toMatchObject({ preset: 'agent' })
  })
})
