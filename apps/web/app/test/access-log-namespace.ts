import { DatabaseSync } from 'node:sqlite'
import {
  AccessLogStore,
  type AccessSearch,
  type FileAccess,
} from '~/services/audit/access-log-store'
import { r2OnMemory } from './r2-on-memory'

export function accessLogOnMemory(bucket = r2OnMemory(), tableRows?: number) {
  const database = new DatabaseSync(':memory:')
  const store = new AccessLogStore(
    {
      sql: (query, ...values) =>
        database.prepare(query).all(...values) as never,
      transaction: (work) => {
        database.exec('BEGIN')
        try {
          work()
          database.exec('COMMIT')
        } catch (error) {
          database.exec('ROLLBACK')
          throw error
        }
      },
      bucket,
    },
    tableRows,
  )
  return { database, store, bucket }
}

export function accessLogNamespace() {
  const stores = new Map<string, AccessLogStore>()
  const storeFor = (workspaceId: string) => {
    const store = stores.get(workspaceId) ?? accessLogOnMemory().store
    stores.set(workspaceId, store)
    return store
  }
  return {
    getByName: (workspaceId: string) => ({
      watch: () => Promise.resolve(),
      record: (_: string, access: FileAccess) =>
        Promise.resolve(void storeFor(workspaceId).record(access)),
      plan: (search: AccessSearch) =>
        Promise.resolve(storeFor(workspaceId).plan(search)),
    }),
  }
}
