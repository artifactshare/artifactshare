export function assertNever(value: never): never {
  const variant: unknown = value
  const kind =
    typeof variant === 'object' && variant !== null && 'kind' in variant
      ? String(variant.kind)
      : String(variant)
  throw new Error(`unhandled variant: ${kind}`)
}
