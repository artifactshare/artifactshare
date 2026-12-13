const DAY_MS = 24 * 60 * 60 * 1000
const CLOCK_MARGIN_MS = 60 * 1000

function localDateParts(date: Date): string {
  const year = String(date.getFullYear()).padStart(4, '0')
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function localDateOf(time: number): string {
  return localDateParts(new Date(time))
}

function parseLocalDate(value: string) {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  if (!match) return null
  const [year, month, day] = [match[1], match[2], match[3]].map(Number) as [
    number,
    number,
    number,
  ]
  const date = new Date(year, month - 1, day)
  return date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day
    ? { year, month, day }
    : null
}

function localDay(value: string) {
  const parts = parseLocalDate(value)
  if (!parts) return null
  const { year, month, day } = parts
  return {
    start: new Date(year, month - 1, day).getTime(),
    end: new Date(year, month - 1, day, 23, 59, 59, 999).getTime(),
  }
}

function cutoffOf(maxDays: number, now: number): number {
  return now + maxDays * DAY_MS
}

export function toLocalDateInputValue(value: string | null): string | null {
  if (!value) return null
  const time = Date.parse(value)
  return Number.isNaN(time) ? null : localDateOf(time)
}

export type LinkExpiryBounds = { min: string; max: string | null }

export function linkExpiryBounds(
  maxDays: number | null,
  now = Date.now(),
): LinkExpiryBounds {
  return {
    min: localDateOf(now),
    max: maxDays === null ? null : localDateOf(cutoffOf(maxDays, now)),
  }
}

export function defaultLinkExpiryDate(
  defaultDays: number | null,
  maxDays: number | null,
  now = Date.now(),
): string | null {
  if (defaultDays === null) return null
  const date = localDateOf(now + defaultDays * DAY_MS)
  const { max } = linkExpiryBounds(maxDays, now)
  return max !== null && date > max ? max : date
}

export type LinkExpiryChoice =
  | { kind: 'ok'; expiresAt: string }
  | { kind: 'invalid'; reason: 'format' | 'past' | 'max' }

export function resolveLinkExpiryDate(
  value: string | null,
  maxDays: number | null,
  now = Date.now(),
): LinkExpiryChoice {
  const day = value ? localDay(value) : null
  if (value === null || day === null)
    return { kind: 'invalid', reason: 'format' }
  if (day.end <= now) return { kind: 'invalid', reason: 'past' }
  if (maxDays === null)
    return { kind: 'ok', expiresAt: new Date(day.end).toISOString() }
  const cutoff = cutoffOf(maxDays, now)
  if (value > localDateOf(cutoff)) return { kind: 'invalid', reason: 'max' }
  const latest = Math.max(day.start, cutoff - CLOCK_MARGIN_MS)
  return {
    kind: 'ok',
    expiresAt: new Date(Math.min(day.end, latest)).toISOString(),
  }
}

export function localDaysUntil(value: string, now = Date.now()): number | null {
  const parts = parseLocalDate(value)
  const today = parseLocalDate(localDateOf(now))
  if (!parts || !today) return null
  return Math.round(
    (Date.UTC(parts.year, parts.month - 1, parts.day) -
      Date.UTC(today.year, today.month - 1, today.day)) /
      DAY_MS,
  )
}

export function formatLocalDate(value: string, locale: string): string {
  const parts = parseLocalDate(value)
  if (!parts) return value
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(
    new Date(parts.year, parts.month - 1, parts.day),
  )
}
