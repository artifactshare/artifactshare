import { Progress } from '@artifactshare/ui/progress'

import type { English, Meeting } from './api'
import { Facts, Offer } from './parts'
import { RetryButton, RetryError, useRetry } from './transcript-coming'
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
  const text = t().meeting.english
  const isQueued = english.state === 'reading' && isRecording
  const body = {
    downloading: text.downloadingBody,
    waiting: t().setup.downloadStuck,
    reading: isQueued ? text.queuedBody : text.readingBody,
    failed: text.failedBody,
  }[english.state]
  const writesAlone = meeting.minutes_by !== null && english.state !== 'failed'
  return (
    <Offer
      label={text.label}
      title={isQueued ? text.queued : text[english.state]}
      live
      isWaiting={
        english.state === 'downloading' ||
        (english.state === 'reading' && !isQueued)
      }
      hasFailed={english.state === 'failed'}
      action={
        english.state === 'failed' && (
          <RetryButton retry={retry} variant="outline" />
        )
      }
    >
      {text.join([
        body,
        ...(place === 'transcript' && isReadable ? [text.readable] : []),
        ...(place === 'minutes' && !writesAlone ? [text.notInMinutes] : []),
      ])}
      {english.state === 'downloading' && (
        <div className="mt-2 flex items-center gap-3">
          <Progress aria-label={text.progress} value={english.share * 100} />
          <Facts className="tabular-nums">
            {text.percent(Math.floor(english.share * 100))}
          </Facts>
        </div>
      )}
      <RetryError retry={retry} />
    </Offer>
  )
}
