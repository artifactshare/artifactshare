const DAY_MS = 24 * 60 * 60 * 1000

export const BOT_UNUSED_NOTICE_DAYS = 90
export const BOT_UNUSED_STOP_DAYS = 30

export function daysBefore(at: Date, days: number): string {
  return new Date(at.getTime() - days * DAY_MS).toISOString()
}

export function daysAfter(iso: string, days: number): string {
  return new Date(Date.parse(iso) + days * DAY_MS).toISOString()
}

export function botAutoStopAt(bot: {
  lastUsedAt: string | null
  unusedNoticeAt: string | null
}): string | null {
  if (!bot.unusedNoticeAt) return null
  if (bot.lastUsedAt && bot.lastUsedAt >= bot.unusedNoticeAt) return null
  return daysAfter(bot.unusedNoticeAt, BOT_UNUSED_STOP_DAYS)
}
