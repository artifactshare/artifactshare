export function measuring(source: D1Database) {
  const counter = {
    rowsRead: 0,
    statements: [] as { query: string; rowsRead: number }[],
  }
  const inner = new WeakMap<
    object,
    { statement: D1PreparedStatement; query: string }
  >()
  const count = <T extends { meta?: { rows_read?: number } }>(
    result: T,
    query: string,
  ) => {
    const rowsRead = result.meta?.rows_read ?? 0
    counter.rowsRead += rowsRead
    counter.statements.push({ query, rowsRead })
    return result
  }
  const observe = (
    statement: D1PreparedStatement,
    query: string,
  ): D1PreparedStatement => {
    const wrapped = new Proxy(statement, {
      get(target, key) {
        if (key === 'bind')
          return (...values: unknown[]) =>
            observe(target.bind(...values), query)
        if (key === 'all' || key === 'run')
          return async () => count(await target[key](), query)
        const value = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    inner.set(wrapped, { statement, query })
    return wrapped
  }
  const db = new Proxy(source, {
    get(target, property) {
      if (property === 'prepare')
        return (query: string) => observe(target.prepare(query), query)
      if (property === 'batch')
        return async (statements: D1PreparedStatement[]) => {
          const batched = statements.map(
            (statement) => inner.get(statement) ?? { statement, query: '' },
          )
          const results = await target.batch(
            batched.map(({ statement }) => statement),
          )
          return results.map((result, index) =>
            count(result, batched[index]!.query),
          )
        }
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { db, counter }
}
