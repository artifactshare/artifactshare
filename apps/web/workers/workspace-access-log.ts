import { DurableObject } from 'cloudflare:workers'
import { readWorkspaceFlag } from '../app/lib/feature-flags.server'
import { logErrorDiagnostic } from '../app/lib/error-diagnostics.server'
import {
  AccessLogStore,
  type AccessSearch,
  type AccessSearchPlan,
  type FileAccess,
  SEAL_DELAY_MS,
} from '../app/services/audit/access-log-store'
import { deleteBusinessAuditRows } from '../app/services/audit/audit-log-retention.server'
import { withDb } from '../app/services/db.server'
import { deleteArtifactsByPrefix } from '../app/services/storage.server'

const DAY_MS = 86_400_000
const KEPT_AFTER_END_MS = 30 * DAY_MS
const KEPT_BUSINESS_ROWS_MS = 400 * DAY_MS
const BUSY_MONTH_ROWS = 10_000_000
const WORKSPACE = 'workspace'
const ENDED_AT = 'ended_at'

export class WorkspaceAccessLog extends DurableObject<Cloudflare.Env> {
  #opened: AccessLogStore | undefined

  get #store(): AccessLogStore {
    return (this.#opened ??= new AccessLogStore({
      sql: (query, ...values) =>
        this.ctx.storage.sql.exec<never>(query, ...values).toArray(),
      transaction: (work) => this.ctx.storage.transactionSync(work),
      bucket: this.env.BUCKET,
    }))
  }

  async watch(workspaceId: string): Promise<void> {
    await this.#wakeBy(workspaceId, Date.now() + DAY_MS)
  }

  async record(workspaceId: string, access: FileAccess): Promise<void> {
    const { filledTable } = this.#store.record(access)
    await this.#wakeBy(
      workspaceId,
      Date.now() + (filledTable ? SEAL_DELAY_MS : DAY_MS),
    )
  }

  async #wakeBy(workspaceId: string, at: number): Promise<void> {
    const alarm = await this.ctx.storage.getAlarm()
    if (alarm !== null && alarm <= at) return
    if (alarm === null) this.ctx.storage.kv.put(WORKSPACE, workspaceId)
    await this.ctx.storage.setAlarm(at)
  }

  plan(search: AccessSearch): AccessSearchPlan {
    return this.#store.plan(search)
  }

  async alarm(): Promise<void> {
    const now = Date.now()
    await this.ctx.storage.setAlarm(now + DAY_MS)
    const workspaceId = this.ctx.storage.kv.get<string>(WORKSPACE)!
    const prefix = `access-log/${workspaceId}/`
    if (await this.#isOver(workspaceId, now)) {
      await deleteArtifactsByPrefix(this.env.BUCKET, prefix)
      const left = await this.env.BUCKET.list({ prefix, limit: 1 })
      if (left.objects.length > 0)
        throw new Error('Access log files remain after the purge')
      await this.#deleteBusinessRows(workspaceId, now)
      this.#opened = undefined
      await this.ctx.storage.deleteAlarm()
      await this.ctx.storage.deleteAll()
      console.info('audit_access_log_purged', { workspace_id: workspaceId })
      return
    }
    await this.#deleteBusinessRows(workspaceId, now - KEPT_BUSINESS_ROWS_MS)
    await this.#store.expire(now)
    const nextSeal = await this.#store.seal(prefix, now)
    if (nextSeal !== null) {
      await this.ctx.storage.setAlarm(Math.min(nextSeal, now + DAY_MS))
      return
    }
    const rows = this.#store.recordedInMonthOf(now)
    if (rows > BUSY_MONTH_ROWS)
      logErrorDiagnostic('audit_access_log_busy', new Error('Busy month'), {
        workspace_id: workspaceId,
        rows,
      })
  }

  async #deleteBusinessRows(workspaceId: string, upTo: number): Promise<void> {
    await withDb(
      (db) =>
        deleteBusinessAuditRows(db, workspaceId, new Date(upTo).toISOString()),
      this.env.DB,
    )
  }

  async #isOver(workspaceId: string, now: number): Promise<boolean> {
    const workspace = await withDb(
      (db) =>
        db
          .selectFrom('workspaces')
          .select('id')
          .where('id', '=', workspaceId)
          .executeTakeFirst(),
      this.env.DB,
    )
    if (!workspace) return true
    if (await readWorkspaceFlag('business-audit-log', workspaceId)) {
      this.ctx.storage.kv.delete(ENDED_AT)
      return false
    }
    const endedAt = this.ctx.storage.kv.get<number>(ENDED_AT)
    if (endedAt === undefined) this.ctx.storage.kv.put(ENDED_AT, now)
    return endedAt !== undefined && now - endedAt >= KEPT_AFTER_END_MS
  }
}
