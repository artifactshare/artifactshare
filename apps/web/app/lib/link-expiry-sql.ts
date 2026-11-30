const IDENTIFIER = /^[a-z_]+(?:\.[a-z_]+)?$/u

export function linkExpiryShapeSql(column: string): string {
  if (!IDENTIFIER.test(column)) throw new Error(`not a column: ${column}`)
  return `strftime('%Y-%m-%dT%H:%M:%S', ${column}) = substr(${column}, 1, 19)
    AND substr(${column}, -1) = 'Z'
    AND substr(${column}, 12, 2) BETWEEN '00' AND '23'
    AND (
      length(${column}) = 20
      OR (
        length(${column}) > 21
        AND substr(${column}, 20, 1) = '.'
        AND substr(${column}, 21, length(${column}) - 21) NOT GLOB '*[^0-9]*'
      )
    )`
}
