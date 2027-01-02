export function measuring(source: D1Database) {
  const counter = { rowsRead: 0 }
  const inner = new WeakMap<object, D1PreparedStatement>()
  const count = <T extends { meta?: { rows_read?: number } }>(result: T) => {
    counter.rowsRead += result.meta?.rows_read ?? 0
    return result
  }
  const observe = (statement: D1PreparedStatement): D1PreparedStatement => {
    const wrapped = new Proxy(statement, {
      get(target, key) {
        if (key === 'bind')
          return (...values: unknown[]) => observe(target.bind(...values))
        if (key === 'all' || key === 'run')
          return async () => count(await target[key]())
        const value = Reflect.get(target, key)
        return typeof value === 'function' ? value.bind(target) : value
      },
    })
    inner.set(wrapped, statement)
    return wrapped
  }
  const db = new Proxy(source, {
    get(target, property) {
      if (property === 'prepare')
        return (query: string) => observe(target.prepare(query))
      if (property === 'batch')
        return async (statements: D1PreparedStatement[]) =>
          (
            await target.batch(
              statements.map((statement) => inner.get(statement) ?? statement),
            )
          ).map(count)
      const value = Reflect.get(target, property)
      return typeof value === 'function' ? value.bind(target) : value
    },
  })
  return { db, counter }
}
