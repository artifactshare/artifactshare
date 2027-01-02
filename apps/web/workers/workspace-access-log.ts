import { DurableObject } from 'cloudflare:workers'
import {
  AccessLogStore,
  type FileAccess,
  type FileAccessRow,
  type FileAccessSearch,
  type SqlRunner,
} from '../app/services/audit/access-log-store'

const DAY_MS = 86_400_000
const WORKSPACE = 'workspace'

export class WorkspaceAccessLog extends DurableObject<Cloudflare.Env> {
  #opened: AccessLogStore | undefined

  get #store(): AccessLogStore {
    const run: SqlRunner = (query, ...values) =>
      this.ctx.storage.sql.exec<never>(query, ...values).toArray()
    return (this.#opened ??= new AccessLogStore(run))
  }

  async record(workspaceId: string, access: FileAccess): Promise<void> {
    this.#store.record(access)
    if ((await this.ctx.storage.getAlarm()) !== null) return
    this.ctx.storage.kv.put(WORKSPACE, workspaceId)
    await this.ctx.storage.setAlarm(Date.now() + DAY_MS)
  }

  search(search: FileAccessSearch): FileAccessRow[] {
    return this.#store.search(search)
  }

  async alarm(): Promise<void> {
    await this.ctx.storage.setAlarm(Date.now() + DAY_MS)
    const workspace = await this.env.DB.prepare(
      'SELECT 1 FROM workspaces WHERE id = ?',
    )
      .bind(this.ctx.storage.kv.get<string>(WORKSPACE) ?? '')
      .first()
    if (!workspace) {
      this.#opened = undefined
      await this.ctx.storage.deleteAlarm()
      await this.ctx.storage.deleteAll()
      return
    }
    this.#store.prune(Date.now())
  }
}
