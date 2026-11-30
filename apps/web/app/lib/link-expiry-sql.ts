type Tag<C, T> = (strings: TemplateStringsArray, ...values: C[]) => T

export function linkExpiryShape<C, T>(tag: Tag<C, T>, column: C): T {
  return tag`strftime('%Y-%m-%dT%H:%M:%S', ${column}) = substr(${column}, 1, 19)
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
