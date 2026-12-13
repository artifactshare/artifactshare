export function describedBy(
  ...ids: Array<string | false | null | undefined>
): string | undefined {
  return ids.filter(Boolean).join(' ') || undefined
}
