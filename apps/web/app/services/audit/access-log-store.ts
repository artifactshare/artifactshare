import type { FileAccessType } from '~/lib/audit-log'
import type { DB } from '~/types/db'
import { type AccessLogSegment, SegmentWriter } from './access-log-segment'

type Via = NonNullable<DB['activities']['via']>

export type FileAccess = {
  type: FileAccessType
  at: number
  file: { id: string; name: string }
  actor: {
    id: string
    email: string
    name: string | null
    kind: 'human' | 'bot'
  } | null
  via: Via
  clientName: string | null
}

export type StoredAccess = {
  id: number
  download: 0 | 1
  via: Via
  client: string | null
  file_id: string
  file_name: string
  actor_id: string | null
  actor_email: string | null
  actor_name: string | null
  actor_kind: 'human' | 'bot' | null
}

export type AccessFilter = {
  person: string
  file: { ids: string[]; name: string } | null
  type: FileAccessType | null
}

export type AccessSearch = AccessFilter & {
  low: number
  high: number
  limit: number
}

export type AccessSearchPlan = {
  open: StoredAccess[]
  segments: AccessLogSegment[]
}

type SqlValue = string | number | null

export type AccessLogStorage = {
  sql: <T extends Record<string, SqlValue>>(
    sql: string,
    ...values: SqlValue[]
  ) => T[]
  transaction: (work: () => void) => void
  bucket: R2Bucket
}

type TableSize = { rows: number; characters: number }

type OpenTable = { n: number; month: string; closed: 0 | 1; opened_at: number }

const SAME_ACCESS_WINDOW_MS = 60_000
export const SEAL_DELAY_MS = 2 * SAME_ACCESS_WINDOW_MS
const ROWS_PER_READ = 5_000
const KEPT_DAYS = 366
const IDS_PER_MS = 1_000
const KEYS_PER_DELETE = 1_000
const MAX_TABLE_CHARACTERS = 16_000_000
const COLUMNS =
  'id, download, via, client, file_id, file_name, actor_id, actor_email, actor_name, actor_kind'

const monthOf = (at: number) => new Date(at).toISOString().slice(0, 7)

function monthEnd(month: string): number {
  return Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)
}

export const firstIdAt = (at: number) => at * IDS_PER_MS
export const timeOfId = (id: number) => Math.floor(id / IDS_PER_MS)

export class AccessLogStore {
  readonly #sql: AccessLogStorage['sql']
  readonly #storage: AccessLogStorage
  readonly #tableRows: number
  readonly #sizes = new Map<number, TableSize>()

  constructor(storage: AccessLogStorage, tableRows = 100_000) {
    this.#tableRows = tableRows
    this.#storage = storage
    this.#sql = storage.sql
    this.#sql(`CREATE TABLE IF NOT EXISTS open_tables (
      n INTEGER PRIMARY KEY AUTOINCREMENT, month TEXT NOT NULL,
      closed INTEGER NOT NULL DEFAULT 0, opened_at INTEGER NOT NULL)`)
    this.#sql(`CREATE TABLE IF NOT EXISTS segments (
      n INTEGER PRIMARY KEY, key TEXT NOT NULL, month TEXT NOT NULL,
      first INTEGER NOT NULL, last INTEGER NOT NULL,
      rows INTEGER NOT NULL, downloads INTEGER NOT NULL)`)
    this.#sql(`CREATE TABLE IF NOT EXISTS segment_values (
      kind TEXT NOT NULL, value TEXT NOT NULL, segment INTEGER NOT NULL,
      PRIMARY KEY (kind, value, segment)) WITHOUT ROWID`)
    this.#sql('CREATE TABLE IF NOT EXISTS expired_files (key TEXT PRIMARY KEY)')
  }

  #openTables(): OpenTable[] {
    return this.#sql<OpenTable>('SELECT * FROM open_tables ORDER BY n DESC')
  }

  #size(n: number): TableSize {
    const known = this.#sizes.get(n)
    if (known) return known
    const [size] = this.#sql<TableSize>(
      `SELECT count(*) AS rows, coalesce(sum(length(file_name) +
        coalesce(length(actor_name), 0)), 0) AS characters FROM open_${n}`,
    ) as [TableSize]
    this.#sizes.set(n, size)
    return size
  }

  #open(month: string, at: number): OpenTable {
    const [table] = this.#sql<OpenTable>(
      'INSERT INTO open_tables (month, opened_at) VALUES (?, ?) RETURNING *',
      month,
      at,
    ) as [OpenTable]
    this.#sql(`CREATE TABLE open_${table.n} (
      id INTEGER PRIMARY KEY, download INTEGER NOT NULL, via TEXT NOT NULL,
      client TEXT, file_id TEXT NOT NULL, file_name TEXT NOT NULL,
      actor_id TEXT, actor_email TEXT, actor_name TEXT, actor_kind TEXT)`)
    return table
  }

  record({ type, at, file, actor, via, clientName }: FileAccess): {
    filledTable: boolean
  } {
    const tables = this.#openTables()
    const download = type === 'artifact.download' ? 1 : 0
    // invariant: a page that reloads its data, or a read split into parts, is
    // one row; visitors cannot be told apart, so each of their views is one
    // (test: apps/web/app/services/audit/access-log-store.test.ts).
    const repeated =
      actor !== null &&
      tables.some(
        ({ n }) =>
          this.#sql(
            `SELECT 1 AS found FROM open_${n} WHERE id > ? AND file_id = ?
              AND actor_id = ? AND download = ? AND via = ? AND client IS ? LIMIT 1`,
            firstIdAt(at - SAME_ACCESS_WINDOW_MS),
            file.id,
            actor.id,
            download,
            via,
            clientName,
          ).length > 0,
      )
    if (repeated) return { filledTable: false }

    const month = monthOf(at)
    const firstId = firstIdAt(at)
    const id = tables.reduce((next, { n }) => {
      const [{ last }] = this.#sql<{ last: number | null }>(
        `SELECT max(id) AS last FROM open_${n} WHERE id >= ? AND id < ?`,
        firstId,
        firstId + IDS_PER_MS,
      ) as [{ last: number | null }]
      return last === null ? next : Math.max(next, last + 1)
    }, firstId)
    const { n } =
      tables.find((table) => table.month === month && !table.closed) ??
      this.#open(month, at)
    const size = this.#size(n)
    this.#sql(
      `INSERT INTO open_${n} (${COLUMNS}) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      id,
      download,
      via,
      clientName,
      file.id,
      file.name,
      actor?.id ?? null,
      actor?.email.toLowerCase() ?? null,
      actor?.name ?? null,
      actor?.kind ?? null,
    )
    size.rows++
    size.characters += file.name.length + (actor?.name?.length ?? 0)
    if (size.rows < this.#tableRows && size.characters < MAX_TABLE_CHARACTERS)
      return { filledTable: false }
    this.#sql('UPDATE open_tables SET closed = 1 WHERE n = ?', n)
    return { filledTable: true }
  }

  plan(search: AccessSearch): AccessSearchPlan {
    const { person, file, type, low, high, limit } = search
    const where = ['id >= ?', 'id < ?']
    const values: SqlValue[] = [low, high]
    const segmentWhere = ['last >= ?', 'first < ?']
    const segmentValues: SqlValue[] = [low, high]
    const inSegment = (found: string, ...of: SqlValue[]) => {
      segmentWhere.push(`n IN (${found})`)
      segmentValues.push(...of)
    }
    if (person) {
      where.push('actor_email = ?')
      values.push(person)
      inSegment(
        "SELECT segment FROM segment_values WHERE kind = 'person' AND value = ?",
        person,
      )
    }
    if (file) {
      const ids = JSON.stringify(file.ids)
      where.push(`(file_id IN (SELECT value FROM json_each(?))
        OR (? <> '' AND instr(lower(file_name), lower(?)) > 0))`)
      values.push(ids, file.name, file.name)
      inSegment(
        `SELECT segment FROM json_each(?) AS wanted CROSS JOIN segment_values
            ON kind = 'file' AND segment_values.value = wanted.value
          UNION SELECT segment FROM segment_values
            WHERE ? <> '' AND kind = 'name' AND instr(value, lower(?)) > 0`,
        ids,
        file.name,
        file.name,
      )
    }
    if (type) {
      where.push(`download = ${type === 'artifact.download' ? 1 : 0}`)
      segmentWhere.push(
        type === 'artifact.download' ? 'downloads > 0' : 'downloads < rows',
      )
    }
    return {
      open: this.#openTables().flatMap(({ n }) =>
        this.#sql<StoredAccess>(
          `SELECT ${COLUMNS} FROM open_${n} WHERE ${where.join(' AND ')}
            ORDER BY id DESC LIMIT ${limit}`,
          ...values,
        ),
      ),
      segments: this.#sql<AccessLogSegment>(
        `SELECT key, first, last FROM segments WHERE ${segmentWhere.join(' AND ')}
          ORDER BY last DESC`,
        ...segmentValues,
      ),
    }
  }

  #nextToSeal(): { table: OpenTable; at: number } | null {
    const closed = this.#openTables()
      .filter((table) => table.closed)
      .map((table) => {
        const [{ last }] = this.#sql<{ last: number }>(
          `SELECT max(id) AS last FROM open_${table.n}`,
        ) as [{ last: number }]
        return { table, at: timeOfId(last) + SEAL_DELAY_MS }
      })
    return closed.sort((a, b) => a.at - b.at)[0] ?? null
  }

  // invariant: a crash at any step leaves each row in exactly one place that a
  // search reads, and a retry writes the same key again
  // (test: apps/web/app/services/audit/access-log-store.test.ts).
  async seal(prefix: string, now: number): Promise<number | null> {
    const over = monthOf(now - SEAL_DELAY_MS)
    this.#sql('UPDATE open_tables SET closed = 1 WHERE month < ?', over)
    const next = this.#nextToSeal()
    if (!next || next.at > now) return next && next.at
    const { n, month, opened_at } = next.table
    const key = `${prefix}${month}/${opened_at}-${n}.parquet`
    await this.#storage.bucket.put(key, this.#parquetOf(n), {
      httpMetadata: { contentType: 'application/vnd.apache.parquet' },
    })
    this.#storage.transaction(() => {
      this.#sql(
        `INSERT INTO segments (n, key, month, first, last, rows, downloads)
          SELECT ?, ?, ?, min(id), max(id), count(*), sum(download) FROM open_${n}`,
        n,
        key,
        month,
      )
      for (const [kind, value] of [
        ['person', 'actor_email'],
        ['file', 'file_id'],
        ['name', 'lower(file_name)'],
      ])
        this.#sql(
          `INSERT INTO segment_values (kind, value, segment)
            SELECT DISTINCT ?, ${value}, ? FROM open_${n} WHERE ${value} IS NOT NULL`,
          kind!,
          n,
        )
      this.#drop(n)
    })
    return this.#nextToSeal()?.at ?? null
  }

  #parquetOf(n: number): ArrayBuffer {
    const writer = new SegmentWriter()
    for (let before = Number.MAX_SAFE_INTEGER; ;) {
      const rows = this.#sql<StoredAccess>(
        `SELECT ${COLUMNS} FROM open_${n} WHERE id < ? ORDER BY id DESC LIMIT ${ROWS_PER_READ}`,
        before,
      )
      for (const row of rows) writer.add(row)
      if (rows.length < ROWS_PER_READ) return writer.finish()
      before = rows.at(-1)!.id
    }
  }

  #drop(n: number): void {
    this.#sql(`DROP TABLE open_${n}`)
    this.#sql('DELETE FROM open_tables WHERE n = ?', n)
    this.#sizes.delete(n)
  }

  async expire(now: number): Promise<void> {
    const cutoff = now - KEPT_DAYS * 86_400_000
    const isOver = ({ month }: { month: string }) => monthEnd(month) <= cutoff
    const segments = this.#sql<{ n: number; month: string }>(
      'SELECT n, month FROM segments',
    ).filter(isOver)
    this.#storage.transaction(() => {
      if (segments.length > 0) {
        const gone = JSON.stringify(segments.map(({ n }) => n))
        const inGone = 'IN (SELECT value FROM json_each(?))'
        this.#sql(
          `INSERT INTO expired_files SELECT key FROM segments WHERE n ${inGone}`,
          gone,
        )
        this.#sql(`DELETE FROM segment_values WHERE segment ${inGone}`, gone)
        this.#sql(`DELETE FROM segments WHERE n ${inGone}`, gone)
      }
      for (const { n } of this.#openTables().filter(isOver)) this.#drop(n)
    })
    const keys = this.#sql<{ key: string }>(
      `SELECT key FROM expired_files LIMIT ${KEYS_PER_DELETE}`,
    ).map(({ key }) => key)
    if (keys.length === 0) return
    await this.#storage.bucket.delete(keys)
    this.#sql(
      'DELETE FROM expired_files WHERE key IN (SELECT value FROM json_each(?))',
      JSON.stringify(keys),
    )
  }

  recordedInMonthOf(now: number): number {
    const month = monthOf(now)
    const [{ sealed }] = this.#sql<{ sealed: number }>(
      'SELECT coalesce(sum(rows), 0) AS sealed FROM segments WHERE month = ?',
      month,
    ) as [{ sealed: number }]
    return this.#openTables()
      .filter((table) => table.month === month)
      .reduce((total, { n }) => total + this.#size(n).rows, sealed)
  }
}
