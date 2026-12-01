import { Kysely } from 'kysely'
import type { DB } from '~/types/db'
import { D1Dialect } from 'kysely-d1'
import { env } from 'cloudflare:workers'
import { d1CompatibilityPlugin } from '~/lib/d1-compatibility.server'
import { associateD1Database } from '~/lib/d1-database-registry.server'

export function createSessionDb() {
  const db = new Kysely<DB>({
    dialect: new D1Dialect({ database: env.DB }),
    plugins: [d1CompatibilityPlugin],
  })
  associateD1Database(db, env.DB)
  return db
}
