import { generateKeyPairSync, sign } from 'node:crypto'
import type { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, describe, expect, test, vi } from 'vitest'
import { oauthIssuer } from '~/lib/mcp-metadata'
import { seedUser, seedWorkspace } from '~/test/db-seed-fixture'
import {
  createD1MockFromSqliteRef,
  createMigratedInMemoryDb,
} from '~/test/sqlite-fixture'

const meetings = vi.hoisted(() => ({ on: false }))
const sqliteRef = vi.hoisted(() => ({ current: null as DatabaseSync | null }))

vi.mock('cloudflare:workers', async () => ({
  env: {
    APP_ENV: 'production',
    FLAGS: { getBooleanValue: async () => meetings.on },
    BUCKET: (await import('~/test/r2-on-memory')).r2OnMemory(),
    DB: createD1MockFromSqliteRef(sqliteRef),
    BETTER_AUTH_SECRET: 'test-secret-with-enough-entropy-for-api-tests',
    BETTER_AUTH_URL: 'https://example.com',
  },
  waitUntil: () => {},
}))

import { env } from 'cloudflare:workers'
import { handleApiV1 } from './server.server'

const API = 'https://example.com/api/v1'
const APP = 'artifactshare-meetings'
const { privateKey, publicKey } = generateKeyPairSync('ed25519')

const encode = (value: unknown) =>
  Buffer.from(JSON.stringify(value)).toString('base64url')

function token(claims: Record<string, unknown> = {}) {
  const now = Math.floor(Date.now() / 1000)
  const body = `${encode({ alg: 'EdDSA', kid: 'k1' })}.${encode({
    iss: oauthIssuer('https://example.com'),
    aud: API,
    sub: 'u1',
    azp: APP,
    scope: 'openid files:app',
    iat: now,
    exp: now + 900,
    ...claims,
  })}`
  return `${body}.${sign(null, Buffer.from(body), privateKey).toString('base64url')}`
}

function call(
  path: string,
  {
    bearer,
    method = 'GET',
    body,
    key,
  }: { bearer?: string; method?: string; body?: unknown; key?: string } = {},
) {
  return handleApiV1(
    new Request(`${API}${path}`, {
      method,
      ...(body !== undefined && { body: JSON.stringify(body) }),
      headers: {
        'cf-connecting-ip': '203.0.113.7',
        ...(bearer && { authorization: `Bearer ${bearer}` }),
        ...(key && { 'idempotency-key': key }),
      },
    }),
  )
}

async function refusal(response: Response) {
  const { error } = (await response.json()) as {
    error: { code: string; request_id: string; details?: unknown }
  }
  expect(error.request_id).toBe(response.headers.get('X-Request-Id'))
  expect(response.headers.get('Cache-Control')).toBe('private, no-store')
  return [response.status, error.code]
}

describe('/api/v1', () => {
  let sqlite: DatabaseSync
  let db: ReturnType<typeof createMigratedInMemoryDb>['db']
  const appLimit = vi.fn()
  const refusedLimit = vi.fn()
  const log = vi.spyOn(console, 'log')

  beforeEach(() => {
    const fixture = createMigratedInMemoryDb()
    sqlite = fixture.sqlite
    db = fixture.db
    sqliteRef.current = sqlite
    seedWorkspace(sqlite)
    seedUser(sqlite, 'u1')
    sqlite
      .prepare(
        'INSERT INTO jwks(id,publicKey,privateKey,createdAt) VALUES (?,?,?,?)',
      )
      .run(
        'k1',
        JSON.stringify(publicKey.export({ format: 'jwk' })),
        'unused',
        '2026-01-01T00:00:00.000Z',
      )
    sqlite.exec(`
      INSERT INTO oauthClient(id,clientId,redirectUris) VALUES ('c1','${APP}','[]');
      INSERT INTO oauthConsent(id,clientId,userId,scopes,createdAt) VALUES ('n1','${APP}','u1','[]','2026-01-01T00:00:00.000Z');
    `)
    appLimit.mockReset().mockResolvedValue({ success: true })
    refusedLimit.mockReset().mockResolvedValue({ success: true })
    log.mockReset()
    meetings.on = false
    vi.spyOn(console, 'warn').mockImplementation(() => {})
    vi.spyOn(console, 'error').mockImplementation(() => {})
    Object.assign(env, {
      API_V1_RATELIMIT: { limit: appLimit },
      API_V1_REFUSED_RATELIMIT: { limit: refusedLimit },
    })
  })

  afterEach(async () => {
    sqliteRef.current = null
    await db.destroy()
  })

  test('tells an app who is signed in and what it may do', async () => {
    const response = await call('/connection', { bearer: token() })
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      app: { id: APP },
      person: expect.objectContaining({ id: 'u1' }),
      workspace: expect.objectContaining({ id: expect.any(String) }),
      scopes: ['files:app'],
      features: { meetings: false },
    })
    expect(appLimit).toHaveBeenCalledExactlyOnceWith({ key: `${APP}:u1` })
    expect(refusedLimit).not.toHaveBeenCalled()
  })

  test.each([
    ['no token', () => undefined],
    ['a token for the MCP server', () => token({ aud: `${API}/../../mcp` })],
    ['an expired token', () => token({ exp: 1 })],
    ['a token of an app that is not connected', () => token({ azp: 'other' })],
    ['a token from before every app was cut', () => token({ iat: 1 })],
    ['a token somebody changed', () => `${token().slice(0, -8)}AAAAAAAA`],
  ])('refuses %s and counts it against the address', async (_, bearer) => {
    const response = await call('/connection', { bearer: bearer() })
    expect(await refusal(response)).toEqual([401, 'unauthenticated'])
    expect(response.headers.get('WWW-Authenticate')).toContain('Bearer')
    expect(refusedLimit).toHaveBeenCalledExactlyOnceWith({ key: '203.0.113.7' })
    expect(appLimit).not.toHaveBeenCalled()
  })

  test('refuses an app that was granted nothing here', async () => {
    const response = await call('/connection', {
      bearer: token({ scope: 'openid' }),
    })
    expect(await refusal(response)).toEqual([403, 'insufficient-scope'])
  })

  test('says how long to wait once the points are used up', async () => {
    appLimit.mockResolvedValue({ success: false })
    const response = await call('/connection', { bearer: token() })
    expect(response.headers.get('Retry-After')).toBe('60')
    expect(await refusal(response)).toEqual([429, 'rate-limited'])
  })

  test('stops an address that keeps sending bad tokens', async () => {
    refusedLimit.mockResolvedValue({ success: false })
    expect(await refusal(await call('/connection'))).toEqual([
      429,
      'rate-limited',
    ])
  })

  test('keeps answering when the counter fails', async () => {
    appLimit.mockRejectedValue(new Error('counter down'))
    expect((await call('/connection', { bearer: token() })).status).toBe(200)
  })

  test('asks the app to come back when the keys cannot be read', async () => {
    sqlite.exec('DROP TABLE jwks')
    const response = await call('/connection', { bearer: token() })
    expect(response.headers.get('Retry-After')).toBe('5')
    expect(await refusal(response)).toEqual([503, 'service-unavailable'])
  })

  test('answers an unexpected failure in the same shape', async () => {
    sqlite.exec('ALTER TABLE oauthConsent RENAME TO gone')
    expect(
      await refusal(await call('/connection', { bearer: token() })),
    ).toEqual([500, 'service-error'])
  })

  test('tells an unknown path from a wrong method', async () => {
    expect(await refusal(await call('/nothing'))).toEqual([
      404,
      'unknown-operation',
    ])
    expect(await refusal(await call('/%E0%A4%A'))).toEqual([
      404,
      'unknown-operation',
    ])
    const wrong = await call('/connection', { method: 'POST' })
    expect(wrong.headers.get('Allow')).toBe('GET')
    expect(await refusal(wrong)).toEqual([405, 'method-not-allowed'])
  })

  describe('files of the app', () => {
    const all = () => token({ scope: 'files:app meetings:write' })
    const send = (method: string, path: string, body?: unknown, key?: string) =>
      call(path, { bearer: all(), method, body, key })

    beforeEach(async () => {
      await env.BUCKET.put('r2/mine', '# Weekly')
      meetings.on = true
      const now = '2026-01-01T00:00:00.000Z'
      const workspace = (
        sqlite
          .prepare("SELECT workspace_id AS id FROM users WHERE id='u1'")
          .get() as {
          id: string
        }
      ).id
      sqlite.exec(`
        INSERT INTO publisher_clients(id,user_id,workspace_id,name,app_id,created_at) VALUES
          ('old-pc','u1','${workspace}','Artifact Share Meetings (old)','${APP}','${now}'),
          ('new-pc','u1','${workspace}','Artifact Share Meetings (new)','${APP}','${now}'),
          ('reports','u1','${workspace}','Reports',NULL,'${now}');
        INSERT INTO artifact_containers(id,workspace_id,kind,owner_user_id,name,base_visibility,created_at,updated_at) VALUES
          ('home','${workspace}','inbox','u1','Home','private','${now}','${now}'),
          ('sales','${workspace}','project','u1','Sales','workspace','${now}','${now}'),
          ('hiring','${workspace}','project','u1','Hiring','workspace','${now}','${now}');
        INSERT INTO publisher_destinations(publisher_client_id,project_id,created_at) VALUES
          ('old-pc','sales','${now}'),('new-pc','sales','${now}'),('reports','hiring','${now}');
        INSERT INTO shareables(id,workspace_id,owner_user_id,name,artifact_kind,visibility,container_id,created_by_publisher_client_id,current_version_id,created_at,updated_at) VALUES
          ('mine','${workspace}','u1','minutes.md','markdown_page','private','home','old-pc','v1','${now}','${now}'),
          ('other-app','${workspace}','u1','report.md','markdown_page','private','home','reports','v2','${now}','${now}'),
          ('by-hand','${workspace}','u1','note.md','markdown_page','private','home',NULL,'v3','${now}','${now}');
        INSERT INTO versions(id,shareable_id,artifact_kind,status,entrypoint_path,r2_key,size_bytes,sha256,created_by_id,created_at) VALUES
          ('v1','mine','markdown_page','published','index.md','r2/mine',8,'hash','u1','${now}'),
          ('v2','other-app','markdown_page','published','index.md','r2/other',8,'hash','u1','${now}'),
          ('v3','by-hand','markdown_page','published','index.md','r2/hand',8,'hash','u1','${now}');
      `)
    })

    test('reads a file that another PC of the same person made', async () => {
      const response = await send('GET', '/artifacts/mine')
      expect(await response.json()).toEqual({
        id: 'mine',
        title: 'minutes.md',
        url: 'https://example.com/a/mine',
        format: 'markdown',
        version_id: 'v1',
        visibility: 'private',
        project_id: null,
      })
      const content = await send('GET', '/artifacts/mine/content')
      expect(await content.json()).toEqual({
        version_id: 'v1',
        content: '# Weekly',
      })
    })

    const minutes = {
      name: 'minutes',
      format: 'markdown',
      content: '# Kickoff',
    }

    test('makes one private file for one key', async () => {
      const make = (key?: string, body: unknown = minutes) =>
        send('POST', '/artifacts', body, key)
      const first = (await (await make('k1')).json()) as { id: string }
      expect(first).toMatchObject({
        title: 'Kickoff',
        format: 'markdown',
        visibility: 'private',
        project_id: null,
      })
      expect(
        sqlite
          .prepare(
            'SELECT s.name, s.created_via, c.app_id FROM shareables s JOIN publisher_clients c ON c.id = s.created_by_publisher_client_id WHERE s.id = ?',
          )
          .get(first.id),
      ).toEqual({ name: 'minutes.md', created_via: null, app_id: APP })
      expect(await (await make('k1')).json()).toEqual(first)
      expect(((await (await make('k2')).json()) as { id: string }).id).not.toBe(
        first.id,
      )
      expect(await refusal(await make())).toEqual([400, 'invalid-request'])
      expect(
        await refusal(await make('k3', { ...minutes, name: 'a\0' })),
      ).toEqual([400, 'invalid-request'])
      sqlite
        .prepare(
          "UPDATE shareables SET created_by_publisher_client_id = 'reports' WHERE id = ?",
        )
        .run(first.id)
      expect(await refusal(await make('k1'))).toEqual([
        409,
        'idempotency-key-used',
      ])
    })

    test('makes one file when the same call arrives twice at once', async () => {
      const answers = await Promise.all(
        [1, 2].map(() => send('POST', '/artifacts', minutes, 'same')),
      )
      const ids = await Promise.all(
        answers.map(
          async (answer) => ((await answer.json()) as { id: string }).id,
        ),
      )
      expect(ids[0]).toEqual(expect.any(String))
      expect(ids[1]).toBe(ids[0])
    })

    test('adds a version only on top of the one the app has read', async () => {
      const add = (id: string, expected_version: string, content: string) =>
        send('POST', `/artifacts/${id}/versions`, { expected_version, content })
      const added = (await (await add('mine', 'v1', '# Second')).json()) as {
        version_id: string
      }
      expect(added).toMatchObject({ id: 'mine', title: 'Second' })
      const stale = await add('mine', 'v1', '# Lost')
      expect(await stale.clone().json()).toMatchObject({
        error: { details: { current_version_id: added.version_id } },
      })
      expect(await refusal(stale)).toEqual([409, 'version-conflict'])
      const content = await send('GET', '/artifacts/mine/content')
      expect(await content.json()).toEqual({
        version_id: added.version_id,
        content: '# Second',
      })
      expect(await refusal(await add('other-app', 'v2', 'x'))).toEqual([
        404,
        'not-found',
      ])
    })

    test('hides every file that this app did not make', async () => {
      const meeting = {
        transcript: [],
        notes: '',
        started_at: '2026-01-01T00:00:00Z',
        seconds: 1,
      }
      for (const id of ['other-app', 'by-hand', 'missing']) {
        const answers = await Promise.all([
          send('GET', `/artifacts/${id}`),
          send('GET', `/artifacts/${id}/content`),
          send('DELETE', `/artifacts/${id}`),
          send('PUT', `/artifacts/${id}/location`, { project_id: null }),
          send('PUT', `/artifacts/${id}/meeting`, meeting),
        ])
        for (const answer of answers)
          expect(await refusal(answer)).toEqual([404, 'not-found'])
      }
      expect(
        sqlite.prepare('SELECT count(*) AS n FROM shareables').get(),
      ).toEqual({ n: 3 })
    })

    test('lists the projects chosen on any PC once', async () => {
      const response = await send('GET', '/projects')
      const answer = (await response.json()) as {
        items: { id: string }[]
        choose_url: string
      }
      expect(answer.items.map(({ id }) => id)).toEqual(['sales'])
      expect(answer.choose_url).toMatch(
        /^https:\/\/example\.com\/destinations\/[\w-]+\?account=u1$/,
      )
      await send('GET', '/projects')
      expect(
        sqlite
          .prepare(
            "SELECT count(*) AS n FROM publisher_clients WHERE app_id = 'artifactshare-meetings'",
          )
          .get(),
      ).toEqual({ n: 3 })
    })

    test('shares with a chosen project and nowhere else', async () => {
      const move = (project_id: string | null) =>
        send('PUT', '/artifacts/mine/location', { project_id })
      expect(await (await move('sales')).json()).toMatchObject({
        visibility: 'project',
        project_id: 'sales',
      })
      expect(await refusal(await move('hiring'))).toEqual([
        403,
        'project-not-allowed',
      ])
      expect(await (await move(null)).json()).toMatchObject({
        visibility: 'private',
        project_id: null,
      })
      sqlite.exec(
        "UPDATE shareables SET visibility='workspace' WHERE id='mine'",
      )
      expect(await refusal(await move('sales'))).toEqual([
        409,
        'shared-elsewhere',
      ])
    })

    test('attaches the record of a meeting', async () => {
      const meeting = {
        transcript: [{ start: 0, speaker: 'A', text: 'Hello' }],
        notes: 'n',
        started_at: '2026-01-01T00:00:00Z',
        seconds: 60,
      }
      const put = (body: unknown) =>
        send('PUT', '/artifacts/mine/meeting', body)
      expect(await (await put(meeting)).json()).toEqual({ artifact_id: 'mine' })
      expect(
        sqlite.prepare('SELECT shareable_id, seconds FROM meetings').all(),
      ).toEqual([{ shareable_id: 'mine', seconds: 60 }])
      const wrong = await put({ ...meeting, seconds: -1 })
      expect(await wrong.clone().json()).toMatchObject({
        error: { details: { issues: [{ path: 'seconds' }] } },
      })
      expect(await refusal(wrong)).toEqual([400, 'invalid-request'])
      expect(
        await refusal(await put({ ...meeting, notes: 'x'.repeat(1_500_000) })),
      ).toEqual([413, 'file-too-large'])
      meetings.on = false
      expect(await refusal(await put(meeting))).toEqual([
        403,
        'feature-unavailable',
      ])
      const filesOnly = await call('/artifacts/mine/meeting', {
        bearer: token(),
        method: 'PUT',
        body: meeting,
      })
      expect(await refusal(filesOnly)).toEqual([403, 'insufficient-scope'])
    })

    test('deletes a file once', async () => {
      const remove = () => send('DELETE', '/artifacts/mine')
      expect(await (await remove()).json()).toEqual({ id: 'mine' })
      expect(await env.BUCKET.get('r2/mine')).toBeNull()
      expect(await refusal(await remove())).toEqual([404, 'not-found'])
    })
  })

  test('logs each call once without saying who made it', async () => {
    await call('/connection', { bearer: token() })
    expect(log).toHaveBeenCalledExactlyOnceWith(
      'artifactshare_api_v1_request',
      {
        operation: 'getConnection',
        app: APP,
        status: 200,
        code: null,
        durationMs: expect.any(Number),
        requestId: expect.any(String),
      },
    )
  })
})
