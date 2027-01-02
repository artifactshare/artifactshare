import { useRef, useState } from 'react'

import {
  type Assistant,
  type Meeting,
  getsEnglish,
  isBusy,
  loadDetail,
  openTodos,
  writeMinutes,
} from './api'
import { markdown, titleOf, writingRequest } from './format'

export type Phase = 'waiting' | 'starting' | 'failed'

async function write(meeting: Meeting, assistant: Assistant) {
  const { notes, segments } = await loadDetail(meeting.id)
  if (segments.length === 0 || notes.minutes_by === null) return
  const carried = notes.follows
    ? await openTodos(notes.follows, meeting.id)
    : []
  const title = titleOf({ id: meeting.id, title: notes.title })
  const transcript = markdown(meeting, title, segments, notes, carried)
  await writeMinutes(
    meeting.id,
    assistant,
    writingRequest(transcript, carried),
    carried,
    true,
  )
}

export function useMinutesQueue(refresh: () => Promise<void>) {
  const [tries, setTries] = useState<
    ReadonlyMap<number, 'starting' | 'failed' | 'over'>
  >(new Map())

  const started = useRef(new Set<number>())

  const phaseOf = (meeting: Meeting): Phase | undefined => {
    if (
      meeting.minutes_by === null ||
      meeting.has_minutes ||
      meeting.failure ||
      meeting.work.state !== 'idle'
    )
      return undefined
    const last = tries.get(meeting.id) ?? 'waiting'
    return last === 'over' ? undefined : last
  }

  const start = async (meeting: Meeting, assistant: Assistant) => {
    if (started.current.has(meeting.id)) return
    started.current.add(meeting.id)
    const note = (state: 'starting' | 'failed' | 'over') =>
      setTries((known) => new Map(known).set(meeting.id, state))
    note('starting')
    try {
      await write(meeting, assistant)
      await refresh()
      note('over')
    } catch (e) {
      console.error(e)
      note('failed')
    }
  }

  const writeNext = (meetings: Meeting[]) => {
    const next = meetings.find((meeting) => {
      if (
        meeting.status.state !== 'transcribed' ||
        getsEnglish(meeting) ||
        phaseOf(meeting) !== 'waiting'
      )
        return false
      const earlier = meetings.find(({ id }) => id === meeting.follows)
      const mustWait =
        earlier &&
        (isBusy(earlier.work) ||
          ['waiting', 'starting'].includes(phaseOf(earlier) ?? ''))
      return !mustWait
    })
    if (next?.minutes_by) void start(next, next.minutes_by)
  }
  return { phaseOf, writeNext }
}
