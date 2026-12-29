import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { unstable_splitSqlQuery } from 'wrangler'
import { createD1TestServer, d1TestWorker } from '../test/d1-test-server'
import { requestTimeD1 } from '../test/request-time-d1'

const d1 = requestTimeD1()
vi.mock('cloudflare:workers', () => ({
  env: {
    DB: d1.binding,
    BETTER_AUTH_URL: 'https://artifactshare.com',
    BETTER_AUTH_SECRET: randomBytes(32).toString('hex'),
  },
}))
const logged = vi.spyOn(console, 'error')
const { createAuth } = await import('../services/auth/auth.server')

const server = createD1TestServer()
const worker = d1TestWorker(server)
const queries: string[] = []

beforeAll(async () => {
  await server.listen()
  const database = (await worker.getEnv()).DB
  const schema = readFileSync(
    new URL('../../db/schema.sql', import.meta.url),
    'utf8',
  )
  await database.batch(
    unstable_splitSqlQuery(schema).map((sql) => database.prepare(sql)),
  )
  d1.connect(
    new Proxy(database, {
      get(target, key) {
        if (key === 'prepare')
          return (query: string) => {
            queries.push(query)
            return target.prepare(query)
          }
        const value = Reflect.get(target, key) as unknown
        return typeof value === 'function' ? value.bind(target) : value
      },
    }),
  )
})
afterAll(() => server.close())

test('initialization finishes before any request and logs nothing', async () => {
  await createAuth().$context
  expect(queries).toEqual([])
  expect(logged).not.toHaveBeenCalled()
})

test('the first session read in an isolate does not read the table definitions', async () => {
  const session = await createAuth().api.getSession({
    headers: new Headers(),
  })

  expect(session).toBeNull()
  expect(
    queries.filter((query) => /sqlite_master|table_info/i.test(query)),
  ).toEqual([])
})

test('db/schema.sql matches what Better Auth expects', async () => {
  const context = await createAuth().$context
  expect(context.explicitSchemaCheck).toBeTypeOf('function')
  await context.explicitSchemaCheck!()
  expect(queries.some((query) => /table_info/i.test(query))).toBe(true)
})

test('the first request for the MCP resource creates its row', async () => {
  const response = await createAuth().handler(
    new Request('https://artifactshare.com/api/auth/oauth2/register', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        client_name: 'Example',
        redirect_uris: ['https://client.example/callback'],
        token_endpoint_auth_method: 'none',
      }),
    }),
  )

  expect(response.status, await response.clone().text()).toBeLessThan(300)
  const { DB } = await worker.getEnv()
  expect(
    (await DB.prepare('SELECT identifier FROM oauthResource').all()).results,
  ).toEqual([{ identifier: 'https://artifactshare.com/mcp' }])
})
