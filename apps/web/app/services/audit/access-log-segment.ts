import { parquetMetadata, parquetRead } from 'hyparquet'
import { parquetWriteBuffer } from 'hyparquet-writer'
import type { AccessFilter, StoredAccess } from './access-log-store'

export type AccessLogSegment = { key: string; first: number; last: number }

const ROW_GROUP_ROWS = 10_000

const COLUMNS = {
  id: 'INT64',
  occurred_at: 'TIMESTAMP',
  download: 'BOOLEAN',
  via: 'STRING',
  client: 'STRING',
  file_id: 'STRING',
  file_name: 'STRING',
  actor_id: 'STRING',
  actor_email: 'STRING',
  actor_name: 'STRING',
  actor_kind: 'STRING',
} as const

type Column = keyof typeof COLUMNS
const STORED = Object.keys(COLUMNS).filter(
  (name) => name !== 'occurred_at',
) as Array<Exclude<Column, 'occurred_at'>>

export class SegmentWriter {
  readonly #strings = new Map<string, string>()
  readonly #columns = Object.fromEntries(
    Object.keys(COLUMNS).map((name) => [name, [] as unknown[]]),
  ) as Record<Column, unknown[]>

  add(row: StoredAccess): void {
    for (const name of STORED) {
      const value = row[name]
      this.#columns[name].push(
        name === 'id'
          ? BigInt(value as number)
          : name === 'download'
            ? value === 1
            : typeof value === 'string'
              ? this.#shared(value)
              : null,
      )
    }
    this.#columns.occurred_at.push(new Date(Math.floor(row.id / 1_000)))
  }

  #shared(value: string): string {
    const known = this.#strings.get(value)
    if (known !== undefined) return known
    this.#strings.set(value, value)
    return value
  }

  finish(): ArrayBuffer {
    return parquetWriteBuffer({
      columnData: Object.entries(COLUMNS).map(([name, type]) => ({
        name,
        type,
        data: this.#columns[name as Column],
        nullable: !['id', 'occurred_at', 'download'].includes(name),
      })),
      rowGroupSize: ROW_GROUP_ROWS,
    })
  }
}

const lowerAscii = (value: string) =>
  value.replace(/[A-Z]/gu, (letter) => letter.toLowerCase())

type Check = {
  columns: Column[]
  passes: (...values: unknown[]) => boolean
}

function checksFor({ person, file, type }: AccessFilter): Check[] {
  const checks: Check[] = []
  if (person)
    checks.push({
      columns: ['actor_email'],
      passes: (email) => email === person,
    })
  if (file) checks.push(fileCheck(file))
  if (type)
    checks.push({
      columns: ['download'],
      passes: (download) => download === (type === 'artifact.download'),
    })
  return checks
}

function fileCheck({ ids, name }: NonNullable<AccessFilter['file']>): Check {
  const wantedIds = new Set<unknown>(ids)
  if (!name) return { columns: ['file_id'], passes: (id) => wantedIds.has(id) }
  const wantedName = lowerAscii(name)
  const seen = new Map<unknown, boolean>()
  const isNamed = (value: unknown) => {
    const known = seen.get(value)
    if (known !== undefined) return known
    const named = lowerAscii(`${value}`).includes(wantedName)
    seen.set(value, named)
    return named
  }
  return {
    columns: ['file_id', 'file_name'],
    passes: (id, fileName) => wantedIds.has(id) || isNamed(fileName),
  }
}

type Columns = Record<Column, unknown[]>

export class SegmentReader {
  readonly segment: AccessLogSegment
  readonly #filter: AccessFilter
  readonly #file: Promise<{
    file: ArrayBuffer
    metadata: ReturnType<typeof parquetMetadata>
  }>
  #group: { start: number; columns: Promise<Columns> } | undefined
  #positions: Promise<number[] | null> | undefined
  #ids: Promise<number[]> | undefined

  constructor(
    bucket: R2Bucket,
    segment: AccessLogSegment,
    filter: AccessFilter,
  ) {
    this.segment = segment
    this.#filter = filter
    this.#file = bucket.get(segment.key).then(async (object) => {
      if (!object) throw new Error('Access log segment is missing')
      const file = await object.arrayBuffer()
      return { file, metadata: parquetMetadata(file) }
    })
  }

  async #read(
    columns: Column[],
    rowStart: number,
    rowEnd: number,
  ): Promise<Columns> {
    const read = Object.fromEntries(
      columns.map((column) => [column, Array(rowEnd - rowStart)]),
    ) as Columns
    await parquetRead({
      ...(await this.#file),
      columns,
      rowStart,
      rowEnd,
      onChunk: ({ columnName, columnData, rowStart: first }) => {
        const values = read[columnName as Column]
        for (let at = 0; at < columnData.length; at++)
          values[first - rowStart + at] = columnData[at]
      },
    })
    return read
  }

  async #values(column: Column): Promise<unknown[]> {
    return (await this.#read([column], 0, await this.#rows()))[column]
  }

  async #rows(): Promise<number> {
    return Number((await this.#file).metadata.num_rows)
  }

  async #groupFrom(start: number): Promise<Columns> {
    if (this.#group?.start !== start) {
      const end = Math.min(start + ROW_GROUP_ROWS, await this.#rows())
      this.#group = { start, columns: this.#read(STORED, start, end) }
    }
    return this.#group.columns
  }

  async *#groups(starts: number[]) {
    for (const first of starts)
      yield this.#groupFrom(first).then((columns) => ({ first, columns }))
  }

  async #matching(): Promise<number[] | null> {
    let found: number[] | null = null
    for (const { columns, passes } of checksFor(this.#filter)) {
      const values = await Promise.all(
        columns.map((column) => this.#values(column)),
      )
      found = (found ?? [...values[0]!.keys()]).filter((at) =>
        passes(...values.map((column) => column[at])),
      )
      if (found.length === 0) break
    }
    return found
  }

  async newest(
    low: number,
    high: number,
    limit: number,
  ): Promise<StoredAccess[]> {
    let start = 0
    let end = await this.#rows()
    if (high <= this.segment.last || low > this.segment.first) {
      const ids = await (this.#ids ??= this.#values('id').then((values) =>
        values.map(Number),
      ))
      start = firstBelow(ids, high)
      end = firstBelow(ids, low)
    }
    const matching = await (this.#positions ??= this.#matching())
    const wanted = matching
      ? matching.filter((at) => at >= start && at < end).slice(0, limit)
      : Array.from(
          { length: Math.max(0, Math.min(limit, end - start)) },
          (_, offset) => start + offset,
        )
    const starts = [...new Set(wanted.map(groupStart))]
    const rows: StoredAccess[] = []
    for await (const { first, columns } of this.#groups(starts)) {
      for (const at of wanted)
        if (groupStart(at) === first) rows.push(toStored(columns, at - first))
    }
    return rows
  }
}

const groupStart = (at: number) => at - (at % ROW_GROUP_ROWS)

function toStored(columns: Columns, at: number): StoredAccess {
  return {
    ...Object.fromEntries(STORED.map((name) => [name, columns[name][at]])),
    id: Number(columns.id[at]),
    download: columns.download[at] ? 1 : 0,
  } as StoredAccess
}

function firstBelow(newestFirst: number[], limit: number): number {
  let low = 0
  let high = newestFirst.length
  while (low < high) {
    const middle = (low + high) >>> 1
    if (newestFirst[middle]! < limit) high = middle
    else low = middle + 1
  }
  return low
}
