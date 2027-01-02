import type { FileAccessType } from '~/lib/audit-log'
import type { DB } from '~/types/db'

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

export type FileAccessRow = {
  id: string
  type: FileAccessType
  created_at: string
  via: Via
  actor_user_id: string | null
  actor_email: string | null
  actor_name: string | null
  actor_kind: 'human' | 'bot' | null
  client_name: string | null
  target_id: string
  subject_name: string
}

export type FileAccessSearch = {
  from: number | null
  until: number | null
  before: { createdAt: string; id: string } | null
  person: string
  file: { ids: string[]; name: string } | null
  type: FileAccessType | null
  limit: number
}

type SearchKeys = { files: number[] | null; people: number[] | null }

export type SqlRunner = <T extends Record<string, string | number | null>>(
  sql: string,
  ...values: Array<string | number | null>
) => T[]

const SAME_ACCESS_WINDOW_MS = 60_000
const KEPT_DAYS = 366
const IDS_PER_MS = 1_000
const BEFORE_ACTIVITY_IDS = '!'

const monthOf = (at: number) =>
  new Date(at).toISOString().slice(0, 7).replace('-', '')

function monthEnd(month: string): number {
  return Date.UTC(Number(month.slice(0, 4)), Number(month.slice(4)), 1)
}

const firstIdAt = (at: number) => at * IDS_PER_MS

export class AccessLogStore {
  #sql: SqlRunner
  constructor(sql: SqlRunner) {
    this.#sql = sql
    sql(`CREATE TABLE IF NOT EXISTS people (
      id INTEGER PRIMARY KEY, user_id TEXT NOT NULL, email TEXT NOT NULL,
      name TEXT NOT NULL, kind TEXT NOT NULL, UNIQUE(user_id, email, name))`)
    sql('CREATE INDEX IF NOT EXISTS people_email ON people(email)')
    sql(`CREATE TABLE IF NOT EXISTS files (
      id INTEGER PRIMARY KEY, shareable_id TEXT NOT NULL, name TEXT NOT NULL,
      UNIQUE(shareable_id, name))`)
  }

  #months(): string[] {
    return this.#sql<{ name: string }>(
      "SELECT name FROM sqlite_master WHERE type = 'table' AND name GLOB 'accesses_[0-9]*' ORDER BY name DESC",
    ).map(({ name }) => name.slice('accesses_'.length))
  }

  #openMonth(month: string): string {
    const table = `accesses_${month}`
    this.#sql(`CREATE TABLE IF NOT EXISTS ${table} (
      id INTEGER PRIMARY KEY, file INTEGER NOT NULL, person INTEGER,
      download INTEGER NOT NULL, via TEXT NOT NULL, client TEXT)`)
    this.#sql(`CREATE INDEX IF NOT EXISTS ${table}_file ON ${table}(file)`)
    this.#sql(
      `CREATE INDEX IF NOT EXISTS ${table}_person ON ${table}(person) WHERE person IS NOT NULL`,
    )
    this.#sql(
      `CREATE INDEX IF NOT EXISTS ${table}_download ON ${table}(id) WHERE download = 1`,
    )
    return table
  }

  #personId(actor: FileAccess['actor']): number | null {
    if (!actor) return null
    const key = [actor.id, actor.email.toLowerCase(), actor.name ?? '']
    this.#sql(
      'INSERT OR IGNORE INTO people (user_id, email, name, kind) VALUES (?, ?, ?, ?)',
      ...key,
      actor.kind,
    )
    return this.#sql<{ id: number }>(
      'SELECT id FROM people WHERE user_id = ? AND email = ? AND name = ?',
      ...key,
    )[0]!.id
  }

  #fileId({ id, name }: FileAccess['file']): number {
    this.#sql(
      'INSERT OR IGNORE INTO files (shareable_id, name) VALUES (?, ?)',
      id,
      name,
    )
    return this.#sql<{ id: number }>(
      'SELECT id FROM files WHERE shareable_id = ? AND name = ?',
      id,
      name,
    )[0]!.id
  }

  record(access: FileAccess): void {
    const table = this.#openMonth(monthOf(access.at))
    const file = this.#fileId(access.file)
    const person = this.#personId(access.actor)
    const download = access.type === 'artifact.download' ? 1 : 0
    const what = [file, person, download, access.via, access.clientName]
    const firstId = firstIdAt(access.at)
    // invariant: a page that reloads its data, or a read split into parts, is
    // one row; visitors cannot be told apart, so each of their views is one
    // (test: apps/web/app/services/audit/access-log-store.test.ts).
    const windowStart = access.at - SAME_ACCESS_WINDOW_MS
    const repeated =
      person !== null &&
      [...new Set([monthOf(windowStart), monthOf(access.at)])].some(
        (month) =>
          this.#sql(
            `SELECT 1 AS found FROM ${this.#openMonth(month)}
              WHERE file = ? AND person = ? AND download = ? AND via = ? AND client IS ?
                AND id > ? LIMIT 1`,
            ...what,
            firstIdAt(windowStart),
          ).length > 0,
      )
    if (repeated) return
    this.#sql(
      `INSERT INTO ${table} (id, file, person, download, via, client)
        SELECT coalesce(max(id) + 1, ?), ?, ?, ?, ?, ? FROM ${table} WHERE id >= ? AND id < ?`,
      firstId,
      ...what,
      firstId,
      firstId + IDS_PER_MS,
    )
  }

  search(search: FileAccessSearch): FileAccessRow[] {
    const keys = this.#keys(search)
    const [low, high] = idRange(search)
    const rows: FileAccessRow[] = []
    for (const month of this.#months()) {
      const missing = search.limit - rows.length
      if (missing <= 0) break
      if (firstIdAt(monthEnd(month)) <= low) break
      rows.push(...this.#searchMonth(month, keys, search, low, high, missing))
    }
    return rows
  }

  #keys({ file, person }: FileAccessSearch): SearchKeys {
    const files =
      file &&
      this.#sql<{ id: number }>(
        `SELECT id FROM files WHERE shareable_id IN (
          SELECT value FROM json_each(?)
          UNION SELECT shareable_id FROM files WHERE ? <> '' AND instr(lower(name), lower(?)) > 0)`,
        JSON.stringify(file.ids),
        file.name,
        file.name,
      ).map(({ id }) => id)
    const people = person
      ? this.#sql<{ id: number }>(
          'SELECT id FROM people WHERE email = ?',
          person,
        ).map(({ id }) => id)
      : null
    return { files, people }
  }

  #searchMonth(
    month: string,
    { files, people }: SearchKeys,
    { type }: FileAccessSearch,
    low: number,
    high: number,
    limit: number,
  ): FileAccessRow[] {
    const table = `accesses_${month}`
    const where = ['id >= ?', 'id < ?']
    const values: Array<string | number> = [low, high]
    if (type) where.push(`download = ${type === 'artifact.download' ? 1 : 0}`)
    const [column, ids] = files ? ['file', files] : ['person', people]
    if (files && people) {
      where.push('person IN (SELECT value FROM json_each(?))')
      values.push(JSON.stringify(people))
    }
    const newest = (...extra: string[]) =>
      `SELECT id FROM ${table} WHERE ${[...where, ...extra].join(' AND ')} ORDER BY id DESC LIMIT ${limit}`
    const matching = ids
      ? `SELECT access.id FROM json_each(?) AS key CROSS JOIN ${table} AS access
          WHERE access.id IN (${newest(`${column} = key.value`)})
          ORDER BY access.id DESC LIMIT ${limit}`
      : newest()
    return this.#sql<{
      id: number
      download: number
      via: Via
      client_name: string | null
      actor_user_id: string | null
      actor_email: string | null
      actor_name: string | null
      actor_kind: 'human' | 'bot' | null
      target_id: string
      subject_name: string
    }>(
      `SELECT access.id, access.download, access.via, access.client AS client_name,
          people.user_id AS actor_user_id, people.email AS actor_email,
          nullif(people.name, '') AS actor_name, people.kind AS actor_kind,
          files.shareable_id AS target_id, files.name AS subject_name
        FROM (${matching}) AS found
        CROSS JOIN ${table} AS access ON access.id = found.id
        JOIN files ON files.id = access.file
        LEFT JOIN people ON people.id = access.person
        ORDER BY access.id DESC`,
      ...(ids ? [JSON.stringify(ids)] : []),
      ...values,
    ).map(({ id, download, ...row }) => ({
      ...row,
      id: `${BEFORE_ACTIVITY_IDS}${id}`,
      type: download ? 'artifact.download' : 'artifact.view',
      created_at: new Date(Math.floor(id / IDS_PER_MS)).toISOString(),
    }))
  }

  prune(now: number): void {
    const cutoff = now - KEPT_DAYS * 86_400_000
    const months = this.#months()
    const over = months.filter((month) => monthEnd(month) <= cutoff)
    if (over.length === 0) return
    for (const month of over) this.#sql(`DROP TABLE accesses_${month}`)
    const kept = this.#months()
    for (const [names, column] of [
      ['files', 'file'],
      ['people', 'person'],
    ])
      this.#sql(
        `DELETE FROM ${names} WHERE ${[
          '1',
          ...kept.map(
            (month) =>
              `NOT EXISTS (SELECT 1 FROM accesses_${month} WHERE ${column} = ${names}.id)`,
          ),
        ].join(' AND ')}`,
      )
  }
}

function idRange({ from, until, before }: FileAccessSearch): [number, number] {
  const high = Math.min(
    until === null ? Number.MAX_SAFE_INTEGER : firstIdAt(until),
    before === null
      ? Number.MAX_SAFE_INTEGER
      : before.id.startsWith(BEFORE_ACTIVITY_IDS)
        ? Number(before.id.slice(BEFORE_ACTIVITY_IDS.length))
        : firstIdAt(Date.parse(before.createdAt) + 1),
  )
  return [from === null ? 0 : firstIdAt(from), high]
}
