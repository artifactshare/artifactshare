function storedTitle(value: string | null): string | null {
  return value === null || value === '' ? null : value
}

export function editableTitle(s: {
  titleOverride: string | null
  derivedTitle: string | null
}): string | null {
  return storedTitle(s.titleOverride) ?? storedTitle(s.derivedTitle)
}

export function displayTitle(s: {
  titleOverride: string | null
  derivedTitle: string | null
  name: string
}): string {
  return editableTitle(s) ?? s.name
}
