import { Progress } from '@artifactshare/ui/progress'

import type { English, Meeting } from './api'
import { keepFocus } from './keep-focus'
import { Facts, Offer } from './parts'
import {
  RetryButton,
  RetryError,
  TakeBackButton,
  TakeBackError,
  useRetry,
  useTakeBack,
} from './transcript-coming'
import { t } from './i18n/text.ts'

export function EnglishComing({
  meeting,
  english,
  isRecording,
  isReadable,
  place,
  onChanged,
}: {
  meeting: Meeting
  english: English
  isRecording: boolean
  isReadable: boolean
  place: 'minutes' | 'transcript'
  onChanged: () => Promise<void>
}) {
  const retry = useRetry(meeting, onChanged)
  const takeBack = useTakeBack(meeting, onChanged)
  const hasFailed = english.state === 'failed'
  const text = t().meeting.english
  const isQueued = english.state === 'reading' && isRecording
  const body = {
    downloading: text.downloadingBody,
    waiting: text.waitingBody,
    reading: isQueued ? text.queuedBody : text.readingBody,
    failed: text.failedBody(meeting.has_previous),
  }[english.state]
  const writesAlone = meeting.minutes_by !== null && !hasFailed
  const facts = [
    { text: body, applies: true },
    { text: text.previousKept, applies: meeting.has_previous && !hasFailed },
    { text: text.readable, applies: place === 'transcript' && isReadable },
    { text: text.notInMinutes, applies: place === 'minutes' && !writesAlone },
  ]
  return (
    <Offer
      label={text.label}
      title={isQueued ? text.queued : text[english.state]}
      live
      isWaiting={
        english.state === 'downloading' ||
        (english.state === 'reading' && !isQueued)
      }
      hasFailed={hasFailed}
      action={
        (hasFailed || meeting.has_previous) && (
          <div ref={keepFocus} className="flex flex-wrap gap-2">
            {hasFailed && (
              <RetryButton
                retry={retry}
                variant="outline"
                disabled={takeBack.state === 'asked'}
              />
            )}
            {meeting.has_previous && (
              <TakeBackButton
                takeBack={takeBack}
                disabled={retry.state === 'asked'}
              />
            )}
          </div>
        )
      }
    >
      {text.join(facts.filter((fact) => fact.applies).map((fact) => fact.text))}
      {english.state === 'downloading' && <Download share={english.share} />}
      <RetryError retry={retry} />
      <TakeBackError takeBack={takeBack} />
    </Offer>
  )
}

function Download({ share }: { share: number }) {
  const text = t().meeting.english
  return (
    <div className="mt-2 flex items-center gap-3">
      <Progress aria-label={text.progress} value={share * 100} />
      <Facts className="tabular-nums">
        {text.percent(Math.floor(share * 100))}
      </Facts>
    </div>
  )
}
