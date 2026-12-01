export type RecordedStatement = { sql: string; params: unknown[] }

export function recording(source: D1Database) {
  const statements: RecordedStatement[] = []
  const proxy = new Proxy(source, {
    get(target, property) {
      if (property === 'prepare')
        return (sql: string) => {
          const statement = target.prepare(sql)
          return new Proxy(statement, {
            get(inner, key) {
              if (key === 'bind')
                return (...params: unknown[]) => {
                  statements.push({ sql, params })
                  return inner.bind(...params)
                }
              const value = Reflect.get(inner, key)
              return typeof value === 'function' ? value.bind(inner) : value
            },
          })
        }
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { database: proxy, statements }
}

export const CONTAINER_OR_ID_SEARCH =
  /^SEARCH \w+ USING (?:COVERING )?INDEX (?:shareables_container_\w+ \(container_id=|sqlite_autoindex_shareables_1 \(id=)/u

export async function unboundedShareableReads(
  database: D1Database,
  statements: RecordedStatement[],
  bounded = CONTAINER_OR_ID_SEARCH,
) {
  const derived: string[] = []
  const reads: string[] = []
  for (const { sql, params } of statements) {
    if (!/\bshareables\b/u.test(sql) || !/^\s*(?:select|with)\b/iu.test(sql))
      continue
    const names = new Set(['shareables'])
    for (const [, alias] of sql.matchAll(
      /\bshareables"?\s+(?:as\s+)?"?(\w+)"?/giu,
    ))
      if (
        !/^(?:where|on|join|inner|left|cross|order|group|limit|union|set)$/iu.test(
          alias!,
        )
      )
        names.add(alias!)
    const { results } = await database
      .prepare(`EXPLAIN QUERY PLAN ${sql}`)
      .bind(...params)
      .all<{ id: number; parent: number; detail: string }>()
    const readsShareables = (line: string) => {
      const table = /^(?:SCAN|SEARCH) (\w+)\b/u.exec(line)?.[1]
      return table !== undefined && names.has(table)
    }
    const within = (row: { parent: number }, ancestor: number): boolean =>
      row.parent === ancestor ||
      results.some((step) => step.id === row.parent && within(step, ancestor))
    reads.push(...results.map((row) => row.detail).filter(readsShareables))
    derived.push(
      ...results
        .filter(
          (row) =>
            /MATERIALIZE|CO-ROUTINE/u.test(row.detail) &&
            results.some(
              (step) => within(step, row.id) && readsShareables(step.detail),
            ),
        )
        .map((row) => row.detail),
    )
  }
  return {
    reads: reads.length,
    unbounded: [...reads.filter((line) => !bounded.test(line)), ...derived],
  }
}
