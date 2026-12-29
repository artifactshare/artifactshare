import { createHmac } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { afterAll, beforeAll, expect, test } from 'vitest'
import { unstable_splitSqlQuery } from 'wrangler'
import { createPublicTopology } from '../app/test/worker-projects'

const secret = 'auth-startup-test-only-'.repeat(3)
const { server } = createPublicTopology({
  app: {
    APP_ENV: 'development',
    BETTER_AUTH_URL: 'http://localhost',
    BETTER_AUTH_SECRET: secret,
  },
  sandbox: { APP_ENV: 'development', BETTER_AUTH_SECRET: secret },
})
const worker = server.getWorker()

beforeAll(async () => {
  await server.listen()
  const { DB } = await worker.getEnv()
  const schema = await readFile(
    new URL('../db/schema.sql', import.meta.url),
    'utf8',
  )
  await DB.batch(
    unstable_splitSqlQuery(
      schema.replace(/^PRAGMA foreign_keys = ON;$/m, ''),
    ).map((sql) => DB.prepare(sql)),
  )
}, 60_000)
afterAll(() => server.close())

// Auth is built while the module loads, where workerd refuses D1. Only the
// built Worker shows that the instance still answers the first requests.
test('the built Worker answers its first auth requests and registers an MCP client', async () => {
  const [session, metadata, jwks] = await Promise.all([
    worker.fetch('http://localhost/api/auth/get-session'),
    worker.fetch('http://localhost/.well-known/oauth-authorization-server'),
    worker.fetch('http://localhost/api/auth/jwks'),
  ])
  expect(await session.json()).toBeNull()
  expect(await metadata.json()).toMatchObject({
    issuer: 'http://localhost/api/auth',
  })
  expect(await jwks.json()).toMatchObject({ keys: [expect.any(Object)] })

  const registered = await worker.fetch(
    'http://localhost/api/auth/oauth2/register',
    {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Example',
        redirect_uris: ['https://client.example/callback'],
        token_endpoint_auth_method: 'none',
      }),
    },
  )
  expect(registered.ok, await registered.clone().text()).toBe(true)
  const { DB } = await worker.getEnv()
  expect(
    (await DB.prepare('SELECT resourceId FROM oauthClientResource').all())
      .results,
  ).toEqual([{ resourceId: 'http://localhost/mcp' }])
}, 60_000)

// A D1 failure must not send someone who is signed in to the sign-in page.
test('the built Worker answers 503 when it cannot read the session', async () => {
  const { DB } = await worker.getEnv()
  const signature = createHmac('sha256', secret)
    .update('session-1')
    .digest('base64')
  const headers = {
    cookie: `better-auth.session_token=${encodeURIComponent(`session-1.${signature}`)}`,
  }
  const visit = (path: string) =>
    worker.fetch(`http://localhost${path}`, { headers, redirect: 'manual' })
  expect((await visit('/projects')).status).toBe(302)

  await DB.prepare('ALTER TABLE sessions RENAME TO sessions_away').run()
  try {
    const page = await visit('/projects')
    expect(page.status).toBe(503)
    expect(await page.text()).toContain('route-error-boundary')
    expect((await visit('/api/project-candidates')).status).toBe(503)
  } finally {
    await DB.prepare('ALTER TABLE sessions_away RENAME TO sessions').run()
  }
})
