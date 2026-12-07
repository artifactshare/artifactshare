const DAY_MS = 24 * 60 * 60 * 1000

export const BOT_UNUSED_NOTICE_DAYS = 90
export const BOT_UNUSED_STOP_DAYS = 30
export const BOT_OWNER_LEFT_STOP_DAYS = 30

type BotOwner = { id: string; name: string | null; email: string }

export type BotOwnership =
  | { state: 'owned'; owner: BotOwner }
  | { state: 'owner-left'; owner: BotOwner; autoStopAt: string | null }
  | { state: 'ownerless'; autoStopAt: string | null }

export function botOwnership(row: {
  ownerId: string | null
  ownerName: string | null
  ownerEmail: string | null
  ownerActive: boolean
  ownerLeftNoticeAt: string | null
}): BotOwnership {
  const autoStopAt = row.ownerLeftNoticeAt
    ? daysAfter(row.ownerLeftNoticeAt, BOT_OWNER_LEFT_STOP_DAYS)
    : null
  if (row.ownerId === null || row.ownerEmail === null)
    return { state: 'ownerless', autoStopAt }
  const owner = { id: row.ownerId, name: row.ownerName, email: row.ownerEmail }
  return row.ownerActive
    ? { state: 'owned', owner }
    : { state: 'owner-left', owner, autoStopAt }
}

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
