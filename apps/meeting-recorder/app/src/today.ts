import type { Calendar, Meeting, PlannedEvent } from './api'
import { t } from './i18n/text.ts'

const NEAR_MS = 10 * 60_000
const WHOLE_SHIFT_MS = 4 * 60 * 60_000

export type Today = {
  next: PlannedEvent | undefined
  others: { event: PlannedEvent; recorded: number | undefined }[]
}

export function todayOf(
  calendar: Calendar | undefined,
  meetings: Meeting[],
  now = Date.now(),
): Today {
  const events =
    calendar?.state === 'on' ? calendar.events.filter((e) => e.end > now) : []
  const recordedAs = (event: PlannedEvent) =>
    meetings.find(({ planned }) => planned === event.id)?.id
  const open = events.filter((event) => recordedAs(event) === undefined)
  const next =
    open.find(({ start }) => Math.abs(start - now) <= NEAR_MS) ??
    open.findLast(
      ({ start, end }) => start <= now && end - start < WHOLE_SHIFT_MS,
    ) ??
    open.find(({ start }) => start > now)
  return {
    next,
    others: events
      .filter((event) => event !== next)
      .map((event) => ({ event, recorded: recordedAs(event) })),
  }
}

export const isRunning = ({ start }: PlannedEvent, now = Date.now()) =>
  start <= now

export function untilText(
  event: PlannedEvent,
  now = Date.now(),
): string | undefined {
  if (isRunning(event, now)) return t().plans.running
  const minutes = Math.ceil((event.start - now) / 60_000)
  return minutes <= 60 ? t().plans.until(minutes) : undefined
}
