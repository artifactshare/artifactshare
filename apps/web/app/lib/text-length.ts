export function characterCount(value: string): number {
  return Array.from(value).length
}

export function clipCodePoints(value: string, max: number): string {
  return Array.from(value.trim()).slice(0, max).join('')
}
