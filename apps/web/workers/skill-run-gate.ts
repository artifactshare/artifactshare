import { DurableObject } from 'cloudflare:workers'
import {
  billedLiteSeconds,
  busyRefusal,
  monthOf,
  placeRun,
  screenCall,
  type GateView,
  type ScriptSize,
  type SkillRunLimits,
  type SkillRunRefusal,
} from '../app/services/skill/skill-run-policy.server'
import type { SkillRunnerEnv } from './skill-runner'

const MINUTE_MS = 60_000
const LEASE_MARGIN_MS = 2 * MINUTE_MS

export type GateAdmission =
  | { kind: 'admitted'; slot: number; queuedMs: number }
  | { kind: 'refused'; refusal: SkillRunRefusal }

export class SkillRunGate extends DurableObject<SkillRunnerEnv> {
  #waiters = new Set<() => void>()

  constructor(ctx: DurableObjectState, env: SkillRunnerEnv) {
    super(ctx, env)
    ctx.storage.sql.exec(`
      CREATE TABLE IF NOT EXISTS calls (user_id TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS calls_user_id_at ON calls(user_id, at);
      CREATE TABLE IF NOT EXISTS runs (input_key TEXT NOT NULL, at INTEGER NOT NULL);
      CREATE INDEX IF NOT EXISTS runs_input_key_at ON runs(input_key, at);
      CREATE TABLE IF NOT EXISTS leases (
        slot INTEGER PRIMARY KEY,
        run_id TEXT NOT NULL,
        user_id TEXT NOT NULL,
        expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS usage (month TEXT PRIMARY KEY, lite_seconds INTEGER NOT NULL);
    `)
  }

  async admit(request: {
    runId: string
    userId: string
    inputKey: string
    limits: SkillRunLimits
  }): Promise<GateAdmission> {
    const { limits } = request
    const arrivedAt = Date.now()
    this.#forget(arrivedAt, limits)
    const limited = screenCall(
      this.#times('SELECT at FROM calls WHERE user_id = ?', request.userId),
      limits,
      arrivedAt,
    )
    if (limited) return { kind: 'refused', refusal: limited }
    this.#sql('INSERT INTO calls (user_id, at) VALUES (?, ?)', [
      request.userId,
      arrivedAt,
    ])

    return await this.#place(request, arrivedAt)
  }

  async #place(
    request: Parameters<SkillRunGate['admit']>[0],
    arrivedAt: number,
  ): Promise<GateAdmission> {
    const { limits } = request
    const now = Date.now()
    const placement = placeRun(
      this.#view(request.inputKey, now),
      request.userId,
      limits,
      now,
    )
    if (placement.kind === 'refused') return placement
    if (placement.kind === 'admitted') {
      this.#sql(
        'INSERT OR REPLACE INTO leases (slot, run_id, user_id, expires_at) VALUES (?, ?, ?, ?)',
        [
          placement.slot,
          request.runId,
          request.userId,
          now + limits.runTimeoutMs + LEASE_MARGIN_MS,
        ],
      )
      this.#sql('INSERT INTO runs (input_key, at) VALUES (?, ?)', [
        request.inputKey,
        now,
      ])
      return {
        kind: 'admitted',
        slot: placement.slot,
        queuedMs: now - arrivedAt,
      }
    }
    const deadline = arrivedAt + limits.queueWaitMs
    if (now >= deadline)
      return { kind: 'refused', refusal: busyRefusal(limits, now) }
    await this.#nextRelease(deadline - now)
    return await this.#place(request, arrivedAt)
  }

  release(lease: {
    slot: number
    runId: string
    held: ReadonlyArray<{ size: ScriptSize; ms: number }>
  }): number {
    const billed = lease.held.reduce(
      (total, attempt) => total + billedLiteSeconds(attempt.size, attempt.ms),
      0,
    )
    this.#sql('DELETE FROM leases WHERE slot = ? AND run_id = ?', [
      lease.slot,
      lease.runId,
    ])
    this.#sql(
      'INSERT INTO usage (month, lite_seconds) VALUES (?, ?) ON CONFLICT (month) DO UPDATE SET lite_seconds = lite_seconds + excluded.lite_seconds',
      [monthOf(Date.now()), billed],
    )
    for (const wake of this.#waiters) wake()
    return billed
  }

  #view(inputKey: string, now: number): GateView {
    return {
      sameInputRunTimes: this.#times(
        'SELECT at FROM runs WHERE input_key = ?',
        inputKey,
      ),
      leases: this.#sql(
        'SELECT slot, user_id FROM leases WHERE expires_at > ?',
        [now],
      ).map((row) => ({ slot: Number(row.slot), userId: String(row.user_id) })),
      monthLiteSeconds: Number(
        this.#sql('SELECT lite_seconds FROM usage WHERE month = ?', [
          monthOf(now),
        ])[0]?.lite_seconds ?? 0,
      ),
    }
  }

  #forget(now: number, limits: SkillRunLimits) {
    this.#sql('DELETE FROM calls WHERE at <= ?', [now - MINUTE_MS])
    this.#sql('DELETE FROM runs WHERE at <= ?', [
      now - limits.sameInputWindowMs,
    ])
    this.#sql('DELETE FROM leases WHERE expires_at <= ?', [now])
  }

  #times(query: string, key: string): number[] {
    return this.#sql(query, [key]).map((row) => Number(row.at))
  }

  #sql(query: string, bindings: SqlStorageValue[]) {
    return this.ctx.storage.sql.exec(query, ...bindings).toArray()
  }

  #nextRelease(waitMs: number): Promise<void> {
    return new Promise((resolve) => {
      const signal = AbortSignal.timeout(waitMs)
      const wake = () => {
        this.#waiters.delete(wake)
        signal.removeEventListener('abort', wake)
        resolve()
      }
      this.#waiters.add(wake)
      signal.addEventListener('abort', wake)
    })
  }
}
