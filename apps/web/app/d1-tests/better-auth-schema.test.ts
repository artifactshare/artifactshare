import { randomBytes } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { afterAll, beforeAll, expect, test, vi } from 'vitest'
import { unstable_splitSqlQuery } from 'wrangler'
import { createD1TestServer, d1TestWorker } from '../test/d1-test-server'

const environment = vi.hoisted(() => ({
  DB: undefined as D1Database | undefined,
  BETTER_AUTH_URL: 'https://artifactshare.com',
  BETTER_AUTH_SECRET: '',
}))
vi.mock('cloudflare:workers', () => ({ env: environment }))
import { createAuth } from '../services/auth/auth.server'

const server = createD1TestServer()
const worker = d1TestWorker(server)
const queries: string[] = []

beforeAll(async () => {
  environment.BETTER_AUTH_SECRET = randomBytes(32).toString('hex')
  await server.listen()
  const database = (await worker.getEnv()).DB
  const schema = readFileSync(
    new URL('../../db/schema.sql', import.meta.url),
    'utf8',
  )
  await database.batch(
    unstable_splitSqlQuery(schema).map((sql) => database.prepare(sql)),
  )
  environment.DB = new Proxy(database, {
    get(target, key) {
      if (key === 'prepare')
        return (query: string) => {
          queries.push(query)
          return target.prepare(query)
        }
      const value = Reflect.get(target, key) as unknown
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
})
afterAll(() => server.close())

test('the first session read in an isolate does not read the table definitions', async () => {
  const session = await createAuth().api.getSession({
    headers: new Headers({ cookie: 'unrelated=1' }),
  })

  expect(session).toBeNull()
  expect(queries).not.toHaveLength(0)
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
