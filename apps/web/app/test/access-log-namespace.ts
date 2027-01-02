import { DatabaseSync } from 'node:sqlite'
import {
  AccessLogStore,
  type FileAccess,
  type FileAccessSearch,
  type SqlRunner,
} from '~/services/audit/access-log-store'

export function accessLogNamespace() {
  const stores = new Map<string, AccessLogStore>()
  const storeFor = (workspaceId: string) => {
    const existing = stores.get(workspaceId)
    if (existing) return existing
    const database = new DatabaseSync(':memory:')
    const run: SqlRunner = (query, ...values) =>
      database.prepare(query).all(...values) as never
    const store = new AccessLogStore(run)
    stores.set(workspaceId, store)
    return store
  }
  return {
    getByName: (workspaceId: string) => ({
      record: (_: string, access: FileAccess) =>
        Promise.resolve(storeFor(workspaceId).record(access)),
      search: (search: FileAccessSearch) =>
        Promise.resolve(storeFor(workspaceId).search(search)),
    }),
  }
}
