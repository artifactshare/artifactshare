import type { Locale } from '~/i18n/messages'

const DEFAULT_TIME_ZONE = 'UTC'

export function nowIso(): string {
  return new Date().toISOString()
}

export function isoMsAgo(ms: number): string {
  return new Date(Date.now() - ms).toISOString()
}

const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR
const WEEK = 7 * DAY
const MONTH = 30 * DAY
const YEAR = 365 * DAY

const RTF_EN = new Intl.RelativeTimeFormat('en', { numeric: 'auto' })
const RTF_JA = new Intl.RelativeTimeFormat('ja', { numeric: 'auto' })
const RTF = {
  en: RTF_EN,
  ja: RTF_JA,
} satisfies Record<Locale, Intl.RelativeTimeFormat>

const dayFormatterCache = new Map<string, Intl.DateTimeFormat>()
const dayKeyFormatterCache = new Map<string, Intl.DateTimeFormat>()
const clockFormatterCache = new Map<string, Intl.DateTimeFormat>()
const recentDateFormatterCache = new Map<string, Intl.DateTimeFormat>()

function dayFormatter(locale: Locale, includeYear: boolean, timeZone: string) {
  const key = `${locale}:${includeYear ? 'year' : 'day'}:${timeZone}`
  let formatter = dayFormatterCache.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(
      locale,
      locale === 'ja'
        ? {
            ...(includeYear ? { year: 'numeric' as const } : {}),
            month: 'numeric',
            day: 'numeric',
            weekday: 'short',
            timeZone,
          }
        : {
            ...(includeYear ? { year: 'numeric' as const } : {}),
            month: 'short',
            day: 'numeric',
            timeZone,
          },
    )
    dayFormatterCache.set(key, formatter)
  }
  return formatter
}

export function formatClockTime(
  iso: string,
  locale: Locale,
  timeZone: string,
): string {
  const key = `${locale}:${timeZone}`
  let formatter = clockFormatterCache.get(key)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat(locale, {
      hour: 'numeric',
      minute: '2-digit',
      timeZone,
    })
    clockFormatterCache.set(key, formatter)
  }
  return formatter.format(new Date(iso))
}

export const TODAY = {
  en: 'Today',
  ja: '今日',
} satisfies Record<Locale, string>

export const YESTERDAY = {
  en: 'Yesterday',
  ja: '昨日',
} satisfies Record<Locale, string>

function localDayKey(d: Date, timeZone = DEFAULT_TIME_ZONE): string {
  let formatter = dayKeyFormatterCache.get(timeZone)
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
    })
    dayKeyFormatterCache.set(timeZone, formatter)
  }
  const parts = formatter.formatToParts(d)
  return `${partValue(parts, 'year')}-${partValue(parts, 'month')}-${partValue(parts, 'day')}`
}

function previousLocalDayKey(at: Date, timeZone = DEFAULT_TIME_ZONE): string {
  const key = localDayKey(at, timeZone)
  const d = new Date(`${key}T00:00:00.000Z`)
  d.setUTCDate(d.getUTCDate() - 1)
  return d.toISOString().slice(0, 10)
}

export type RelativeDayKind = 'today' | 'yesterday' | 'same-year' | 'other-year'

export function relativeDayKind(
  dayKey: string,
  at: Date,
  timeZone = DEFAULT_TIME_ZONE,
): RelativeDayKind {
  if (dayKey === localDayKey(at, timeZone)) return 'today'
  if (dayKey === previousLocalDayKey(at, timeZone)) return 'yesterday'
  return dayKey.slice(0, 4) === localDayKey(at, timeZone).slice(0, 4)
    ? 'same-year'
    : 'other-year'
}

export function isUtcZTimestamp(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{3})?Z$/.test(value))
    return false
  return !Number.isNaN(new Date(value).getTime())
}

function recentDateFormatter(
  locale: Locale,
  style: 'month-day' | 'weekday' | 'weekday-month-day' | 'full',
) {
  const key = `${locale}:${style}`
  let formatter = recentDateFormatterCache.get(key)
  if (!formatter) {
    const options: Intl.DateTimeFormatOptions =
      style === 'full'
        ? { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' }
        : style === 'weekday-month-day'
          ? {
              weekday: 'short',
              month: 'short',
              day: 'numeric',
              timeZone: 'UTC',
            }
          : style === 'weekday'
            ? { weekday: 'short', timeZone: 'UTC' }
            : { month: 'short', day: 'numeric', timeZone: 'UTC' }
    formatter = new Intl.DateTimeFormat(locale, options)
    recentDateFormatterCache.set(key, formatter)
  }
  return formatter
}

export type RecentDatePresentation = {
  label: { primary: string; secondary?: string } | null
  compactLabel: string | null
  fullDate: string | null
}

export function recentDatePresentation(
  dayKey: string,
  locale: Locale,
  at: Date,
  timeZone = DEFAULT_TIME_ZONE,
):
  | (Omit<RecentDatePresentation, 'label'> & {
      label: NonNullable<RecentDatePresentation['label']>
    })
  | null {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dayKey)) return null
  const [year, month, day] = dayKey.split('-')
  if (!year || !month || !day) return null
  const date = new Date(`${dayKey}T00:00:00.000Z`)
  if (Number.isNaN(date.getTime())) return null
  const numeric = `${Number(month)}/${Number(day)}`
  const kind = relativeDayKind(dayKey, at, timeZone)
  const fullDate = recentDateFormatter(locale, 'full').format(date)
  const weekday = recentDateFormatter('ja', 'weekday').format(date)
  const weekdayDate =
    locale === 'ja'
      ? `${numeric}(${weekday})`
      : recentDateFormatter('en', 'weekday-month-day').format(date)
  if (kind === 'today') {
    return {
      label: { primary: TODAY[locale], secondary: weekdayDate },
      compactLabel: TODAY[locale],
      fullDate,
    }
  }
  if (kind === 'yesterday') {
    return {
      label: { primary: YESTERDAY[locale], secondary: weekdayDate },
      compactLabel: locale === 'ja' ? YESTERDAY.ja : 'Yest.',
      fullDate,
    }
  }
  if (kind === 'other-year') {
    return {
      label: {
        primary: locale === 'ja' ? `${year}年` : year,
        secondary: weekdayDate,
      },
      compactLabel: `${year.slice(-2)}\n${numeric}`,
      fullDate,
    }
  }
  return {
    label: {
      primary: weekdayDate,
    },
    compactLabel: numeric,
    fullDate,
  }
}

export function dayBucketKey(
  iso: string,
  timeZone = DEFAULT_TIME_ZONE,
): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return ''
  return localDayKey(d, timeZone)
}

function partValue(
  parts: Intl.DateTimeFormatPart[],
  type: Intl.DateTimeFormatPartTypes,
): string {
  return parts.find((p) => p.type === type)?.value ?? ''
}

function jaDayHeading(
  date: Date,
  includeYear: boolean,
  timeZone: string,
): string {
  const dtf = dayFormatter('ja', includeYear, timeZone)
  const parts = dtf.formatToParts(date)
  const month = partValue(parts, 'month')
  const day = partValue(parts, 'day')
  const weekday = partValue(parts, 'weekday')
  if (includeYear) {
    const year = partValue(parts, 'year')
    return `${year}年${month}月${day}日(${weekday})`
  }
  return `${month}月${day}日(${weekday})`
}

export function formatDayHeading(
  iso: string,
  locale: Locale,
  at: Date = new Date(),
  timeZone = DEFAULT_TIME_ZONE,
): string {
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return ''

  const key = dayBucketKey(iso, timeZone)
  const kind = relativeDayKind(key, at, timeZone)
  if (kind === 'today') return TODAY[locale]
  if (kind === 'yesterday') return YESTERDAY[locale]

  const includeYear = kind === 'other-year'
  if (locale === 'ja') return jaDayHeading(date, includeYear, timeZone)
  return dayFormatter(locale, includeYear, timeZone).format(date)
}

export function groupByDay<T>(
  items: readonly T[],
  getIso: (item: T) => string,
  locale: Locale,
  at: Date = new Date(),
  timeZone = DEFAULT_TIME_ZONE,
): { key: string; heading: string; items: T[] }[] {
  const groups: { key: string; heading: string; items: T[] }[] = []
  for (const item of items) {
    const iso = getIso(item)
    const key = dayBucketKey(iso, timeZone)
    const last = groups.at(-1)
    if (last?.key === key) {
      last.items.push(item)
    } else {
      groups.push({
        key,
        heading: formatDayHeading(iso, locale, at, timeZone),
        items: [item],
      })
    }
  }
  return groups
}

export function localDayKeyFromTimezone(iso: string, timeZone: string): string {
  const t = new Date(iso).getTime()
  if (Number.isNaN(t)) return ''
  return localDayKey(new Date(t), timeZone)
}

function formatDayHeadingFromKey(
  dayKey: string,
  locale: Locale,
  at: Date,
  timeZone = DEFAULT_TIME_ZONE,
): string {
  if (!dayKey) return ''
  const [ys, ms, ds] = dayKey.split('-')
  const y = Number(ys)
  const m = Number(ms)
  const d = Number(ds)
  if (
    !ys ||
    !ms ||
    !ds ||
    Number.isNaN(y) ||
    Number.isNaN(m) ||
    Number.isNaN(d)
  ) {
    return ''
  }

  const kind = relativeDayKind(dayKey, at, timeZone)
  if (kind === 'today') return TODAY[locale]
  if (kind === 'yesterday') return YESTERDAY[locale]

  const date = new Date(Date.UTC(y, m - 1, d))
  const includeYear = kind === 'other-year'
  if (locale === 'ja') return jaDayHeading(date, includeYear, 'UTC')
  return dayFormatter(locale, includeYear, 'UTC').format(date)
}

export function groupByDayKey<T>(
  items: readonly T[],
  getDayKey: (item: T) => string,
  locale: Locale,
  at: Date = new Date(),
  timeZone = DEFAULT_TIME_ZONE,
): { key: string; heading: string; items: T[] }[] {
  const groups: { key: string; heading: string; items: T[] }[] = []
  for (const item of items) {
    const key = getDayKey(item)
    const last = groups.at(-1)
    if (last?.key === key) {
      last.items.push(item)
    } else {
      groups.push({
        key,
        heading: formatDayHeadingFromKey(key, locale, at, timeZone),
        items: [item],
      })
    }
  }
  return groups
}

export function relativeNow(locale: Locale): string {
  return RTF[locale].format(0, 'second')
}

export function formatRelative(
  iso: string,
  locale: Locale,
  at: Date = new Date(),
): string {
  const diffMs = new Date(iso).getTime() - at.getTime()
  const absMs = Math.abs(diffMs)
  const rtf = RTF[locale]

  if (absMs < MINUTE) return rtf.format(0, 'second')
  if (absMs < HOUR) return rtf.format(Math.round(diffMs / MINUTE), 'minute')
  if (absMs < DAY) return rtf.format(Math.round(diffMs / HOUR), 'hour')
  if (absMs < WEEK) return rtf.format(Math.round(diffMs / DAY), 'day')
  if (absMs < MONTH) return rtf.format(Math.round(diffMs / WEEK), 'week')
  if (absMs < YEAR) return rtf.format(Math.round(diffMs / MONTH), 'month')
  return rtf.format(Math.round(diffMs / YEAR), 'year')
}
