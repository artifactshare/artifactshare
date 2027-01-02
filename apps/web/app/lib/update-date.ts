import type { Locale } from '~/i18n/messages'

const UPDATE_DATE_EN = new Intl.DateTimeFormat('en', {
  month: 'long',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
})

export function parseUpdateDate(date: string): Date {
  const [year, month, day] = date.split('-').map(Number)
  return new Date(Date.UTC(year!, month! - 1, day!))
}

export function formatUpdateDate(date: string, locale: Locale): string {
  const parsed = parseUpdateDate(date)
  if (locale === 'ja') {
    return `${parsed.getUTCFullYear()}年${parsed.getUTCMonth() + 1}月${parsed.getUTCDate()}日`
  }
  return UPDATE_DATE_EN.format(parsed)
}
