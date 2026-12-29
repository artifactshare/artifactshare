/**
 * An `env.DB` that exists before its database does, like the binding of a
 * Worker: module code can hold it, but reading it before `connect` throws, as
 * D1 does outside a request.
 */
export function requestTimeD1(): {
  binding: D1Database
  connect: (database: D1Database) => void
} {
  let current: D1Database | undefined
  const binding = new Proxy({} as D1Database, {
    get(_target, key) {
      if (!current)
        throw new Error('Disallowed operation called within global scope.')
      const value = Reflect.get(current, key) as unknown
      return typeof value === 'function' ? value.bind(current) : value
    },
  })
  return {
    binding,
    connect: (database) => {
      current = database
    },
  }
}
