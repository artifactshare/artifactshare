import { Button } from '@artifactshare/ui/button'
import { Checkbox } from '@artifactshare/ui/checkbox'
import {
  Field,
  FieldContent,
  FieldDescription,
  FieldLabel,
} from '@artifactshare/ui/field'
import { Progress } from '@artifactshare/ui/progress'
import { MicrophoneIcon, WarningCircleIcon } from '@phosphor-icons/react'
import { useState } from 'react'

import {
  type Assistant,
  type Meeting,
  type Notes,
  retryTranscript,
  startMeeting,
  takeBackTranscript,
} from './api'
import { progressOf } from './page-sync'
import { StartError } from './mic-error'
import { OtherWays } from './other-ways'
import { ErrorNote, Facts, Lead } from './parts'
import { keepFocus } from './keep-focus'
import { NAMES, useAssistants } from './use-assistants'
import { t } from './i18n/text.ts'

export function TranscriptComing({
  meeting,
  notes,
  after,
  place,
  onChange,
  onChanged,
}: {
  meeting: Meeting
  notes: Notes | undefined
  after: 'recording' | 'meeting' | 'setup'
  place: 'minutes' | 'transcript' | 'above-minutes'
  onChange: (part: Pick<Notes, 'minutes_by'>) => void
  onChanged: () => Promise<void>
}) {
  const assistants = useAssistants() ?? []
  const text = t().transcribing
  const retry = useRetry(meeting, onChanged)
  const canRetry = after !== 'recording'
  const takeBack = useTakeBack(meeting, onChanged)
  const back = meeting.has_previous && <TakeBackButton takeBack={takeBack} />

  if (place === 'above-minutes' && !meeting.failure)
    return <Lead>{text.redoing}</Lead>
  return (
    <section className="flex flex-col items-start gap-3">
      {meeting.failure ? (
        <>
          <Lead>{text.failedBody(meeting.has_previous, !canRetry)}</Lead>
          <RetryError retry={retry} />
          <div className="flex flex-wrap gap-2">
            {canRetry && <RetryButton retry={retry} />}
            {back}
          </div>
          <p className="text-muted-foreground text-sm text-pretty">
            {text.failedAgain}
          </p>
          <details className="text-muted-foreground w-full text-sm">
            <summary className="cursor-pointer">{text.details}</summary>
            <pre className="bg-muted mt-2 max-h-48 overflow-auto rounded-[var(--r-md)] p-3 text-xs whitespace-pre-wrap">
              {meeting.failure}
            </pre>
          </details>
        </>
      ) : (
        <>
          <Lead>
            {t().common.sentences([
              text.kept,
              meeting.status.state === 'transcribing'
                ? text.goesOn
                : (meeting.has_begun ? text.resumesAfter : text.startsAfter)[
                    after
                  ],
            ])}
          </Lead>
          {back}
        </>
      )}
      {place === 'minutes' && !meeting.failure && (
        <AfterTranscript
          assistants={assistants}
          chosen={notes?.minutes_by ?? null}
          onChange={(minutes_by) => onChange({ minutes_by })}
        />
      )}
      <TakeBackError takeBack={takeBack} />
    </section>
  )
}

function AfterTranscript({
  assistants,
  chosen,
  onChange,
}: {
  assistants: Assistant[]
  chosen: Assistant | null
  onChange: (assistant: Assistant | null) => void
}) {
  const assistant = chosen ?? assistants[0]
  if (!assistant) return null
  const others = assistants.filter((name) => name !== assistant)
  return (
    <Field orientation="horizontal">
      <Checkbox
        id="minutes-by"
        checked={chosen !== null}
        onCheckedChange={(on) => onChange(on === true ? assistant : null)}
      />
      <FieldContent>
        <FieldLabel htmlFor="minutes-by">
          {t().transcribing.thenMinutes(NAMES[assistant])}
        </FieldLabel>
        <FieldDescription>{t().transcribing.thenMinutesHint}</FieldDescription>
        {chosen && (
          <OtherWays
            label={t().transcribing.change}
            size="sm"
            className="-ml-2.5 self-start"
            ways={others.map((other) => ({
              label: t().transcribing.changeTo(NAMES[other]),
              run: () => onChange(other),
            }))}
          />
        )}
      </FieldContent>
    </Field>
  )
}

function FailureIcon() {
  return (
    <WarningCircleIcon
      size={20}
      className="text-destructive shrink-0"
      aria-hidden="true"
    />
  )
}

function useRequest(
  request: () => Promise<void>,
  onChanged: () => Promise<void>,
) {
  const [state, setState] = useState<'idle' | 'asked' | 'failed'>('idle')
  const start = async () => {
    setState('asked')
    try {
      await request()
      await onChanged()
      setState('idle')
    } catch (e) {
      console.error(e)
      setState('failed')
    }
  }
  return { state, start }
}

type Request = ReturnType<typeof useRequest>

export const useRetry = ({ id }: Meeting, onChanged: () => Promise<void>) =>
  useRequest(() => retryTranscript(id), onChanged)

export const useTakeBack = ({ id }: Meeting, onChanged: () => Promise<void>) =>
  useRequest(() => takeBackTranscript(id), onChanged)

export function TakeBackButton({
  takeBack,
  disabled,
}: {
  takeBack: Request
  disabled?: boolean
}) {
  return (
    <Button
      variant="outline"
      disabled={disabled}
      onClick={takeBack.start}
      pending={takeBack.state === 'asked'}
    >
      {t().transcribing.takeBack}
    </Button>
  )
}

export function TakeBackError({ takeBack }: { takeBack: Request }) {
  if (takeBack.state !== 'failed') return null
  return (
    <ErrorNote className="basis-full">
      {t().transcribing.takeBackFailed}
    </ErrorNote>
  )
}

export function RetryButton({
  retry,
  variant,
  disabled,
}: {
  retry: Request
  variant?: 'outline'
  disabled?: boolean
}) {
  return (
    <Button
      variant={variant}
      disabled={disabled}
      onClick={retry.start}
      pending={retry.state === 'asked'}
    >
      {t().transcribing.retry}
    </Button>
  )
}

export function RetryError({ retry }: { retry: Request }) {
  if (retry.state !== 'failed') return null
  return (
    <ErrorNote className="basis-full">{t().transcribing.startFailed}</ErrorNote>
  )
}

export function ProgressBar({
  meeting,
  onChanged,
}: {
  meeting: Meeting
  onChanged: () => Promise<void>
}) {
  const [state, setState] = useState<'idle' | 'asked' | 'failed'>('idle')
  const retry = useRetry(meeting, onChanged)
  const record = async () => {
    setState('asked')
    try {
      await startMeeting({ is: 'current' })
      await onChanged()
      setState('idle')
    } catch (e) {
      console.error(e)
      setState('failed')
    }
  }
  const { status } = meeting
  const transcript = progressOf(meeting)
  if (transcript === 'ready') return null
  const isRunning = transcript === 'coming' && status.state === 'transcribing'
  return (
    <footer
      ref={keepFocus}
      aria-label={t().transcribing.label}
      className="border-divider bg-background flex min-h-14 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t px-4 py-2"
    >
      {state === 'failed' && <StartError className="basis-full" />}
      <RetryError retry={retry} />
      <div className="flex min-w-0 flex-1 basis-48 flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-sm">
          <span role="status" className="flex items-center gap-2">
            {transcript === 'failed' && <FailureIcon />}
            {transcript === 'failed'
              ? t().transcribing.failed
              : isRunning
                ? t().transcribing.running
                : t().transcribing.waiting}
          </span>
          {isRunning && (
            <Facts className="tabular-nums">
              {remaining(meeting.remaining_seconds)}
            </Facts>
          )}
        </div>
        {isRunning && (
          <Progress
            aria-label={t().transcribing.label}
            value={status.progress * 100}
          />
        )}
      </div>
      {transcript === 'failed' ? (
        <RetryButton retry={retry} />
      ) : (
        <Button
          variant="outline"
          pending={state === 'asked'}
          pendingLabel={t().common.preparing}
          onClick={record}
        >
          <MicrophoneIcon weight="fill" aria-hidden="true" />
          {t().transcribing.recordNext}
        </Button>
      )}
    </footer>
  )
}

function remaining(seconds: number | null): string {
  const text = t().transcribing.remaining
  if (seconds === null) return text.unknown
  return seconds < 60 ? text.soon : text.minutes(Math.ceil(seconds / 60))
}
