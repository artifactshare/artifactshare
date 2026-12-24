import { daysAfter } from './bot-inventory'

export const API_TOKEN_UNUSED_NOTICE_DAYS = 60
export const API_TOKEN_NOTICE_PERIOD_DAYS = 30
export const API_TOKEN_UNUSED_EXPIRY_DAYS =
  API_TOKEN_UNUSED_NOTICE_DAYS + API_TOKEN_NOTICE_PERIOD_DAYS

export function apiTokenExpiresAt(token: {
  lastUsedAt: string | null
  unusedNoticeAt: string | null
}): string | null {
  if (!token.unusedNoticeAt) return null
  if (token.lastUsedAt && token.lastUsedAt >= token.unusedNoticeAt) return null
  return daysAfter(token.unusedNoticeAt, API_TOKEN_NOTICE_PERIOD_DAYS)
}
