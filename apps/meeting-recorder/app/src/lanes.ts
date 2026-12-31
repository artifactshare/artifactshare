import type { Segment } from './api'

export type Lane = { name: string; spans: { start: number; end: number }[] }

const SAME_BREATH_S = 2
const REACH = 0.006
const SEEK_ERROR_S = 0.1

export function lanesOf(
  segments: Segment[],
  nameOf: (segment: Segment) => string,
): Lane[] {
  const lanes = new Map<string, Lane>()
  const byVoice = segments.toSorted(
    (a, b) => voiceOrder(a) - voiceOrder(b) || a.start - b.start,
  )
  for (const segment of byVoice) {
    const name = nameOf(segment)
    const lane = lanes.get(name) ?? { name, spans: [] }
    lanes.set(name, lane)
    const last = lane.spans.at(-1)
    if (
      last &&
      segment.start >= last.start &&
      segment.start - last.end < SAME_BREATH_S
    )
      last.end = Math.max(last.end, segment.end)
    else lane.spans.push({ start: segment.start, end: segment.end })
  }
  return [...lanes.values()]
}

const voiceOrder = ({ source, speaker }: Segment) =>
  source === 'mic' ? -1 : (speaker ?? Infinity)

export const speakingAt = (seconds: number, { spans }: Lane) =>
  spans.some(
    ({ start, end }) => start <= seconds + SEEK_ERROR_S && seconds < end,
  )

export const lineAt = (seconds: number, segments: Segment[]) =>
  segments.findLast(({ start }) => start <= seconds + SEEK_ERROR_S)

export type Aim = { at: number; segment: Segment | undefined }

export function aimAt(
  seconds: number,
  segments: Segment[],
  length: number,
): Aim {
  const spoken = segments.findLast(
    ({ start, end }) => start <= seconds && seconds < end,
  )
  const near = spoken ?? segments.find(({ start }) => start > seconds)
  const isInReach =
    near !== undefined && Math.abs(near.start - seconds) <= length * REACH
  return {
    at: isInReach ? near.start : seconds,
    segment: isInReach ? near : spoken,
  }
}
