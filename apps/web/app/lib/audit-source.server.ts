import { AsyncLocalStorage } from 'node:async_hooks'
import type { DB } from '~/types/db'

export type AuditSource = {
  via: NonNullable<DB['activities']['via']>
  actorUserId: string | null
  client?: { type: 'oauth_client' | 'development'; id: string | null }
}

const storage = new AsyncLocalStorage<AuditSource>()

export function runWithAuditSource<T>(source: AuditSource, run: () => T): T {
  return storage.run(source, run)
}

export function currentAuditSource(): AuditSource | undefined {
  return storage.getStore()
}
