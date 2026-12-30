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
import { ErrorNote, Facts, Lead } from './parts'
import { keepFocus } from './keep-focus'
import { NAMES, rememberAssistant, useAssistants } from './use-assistants'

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
  after: '今の録音' | '前の会議' | '文字起こしの準備'
  place: 'minutes' | 'transcript' | 'above-minutes'
  onChange: (part: Pick<Notes, 'minutes_by'>) => void
  onChanged: () => Promise<void>
}) {
  const assistants = useAssistants() ?? []
  const [isAsked, setIsAsked] = useState(false)
  const [failed, setFailed] = useState(false)
  const takeBack = async () => {
    setIsAsked(true)
    setFailed(false)
    try {
      await takeBackTranscript(meeting.id)
      await onChanged()
    } catch (e) {
      console.error(e)
      setFailed(true)
    }
    setIsAsked(false)
  }
  const retry = useRetry(meeting, onChanged)
  const canRetry = after !== '今の録音'
  const back = meeting.has_previous && (
    <Button variant="outline" onClick={takeBack} pending={isAsked}>
      前の文字起こしに戻す
    </Button>
  )

  if (place === 'above-minutes' && !meeting.failure)
    return (
      <Lead>文字起こしをやり直しています。この議事録はそのまま残ります</Lead>
    )
  return (
    <section className="flex flex-col items-start gap-3">
      {meeting.failure ? (
        <>
          <Lead>
            文字起こしできませんでした。録音
            {meeting.has_previous && 'と前の文字起こし'}
            は残っています。
            {!canRetry && '今の録音が終わると、もう一度文字起こしできます。'}
          </Lead>
          <RetryError retry={retry} />
          <div className="flex flex-wrap gap-2">
            {canRetry && <RetryButton retry={retry} />}
            {back}
          </div>
          <p className="text-muted-foreground text-sm text-pretty">
            続けて失敗するときは、ほかのアプリを閉じて PC
            に余裕を作ると、うまくいくことがあります。
          </p>
          <details className="text-muted-foreground w-full text-sm">
            <summary className="cursor-pointer">詳細</summary>
            <pre className="bg-muted mt-2 max-h-48 overflow-auto rounded-[var(--r-md)] p-3 text-xs whitespace-pre-wrap">
              {meeting.failure}
            </pre>
          </details>
        </>
      ) : (
        <>
          <Lead>
            この会議の録音は保存してあります。
            {meeting.status.state === 'transcribing'
              ? 'ほかの画面に移っても、文字起こしは続きます。アプリを終了すると、次に開いたときに最初からやり直します。'
              : `${after}が終わりしだい、文字起こしを始めます。`}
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
      {failed && (
        <ErrorNote>元に戻せませんでした。もう一度お試しください</ErrorNote>
      )}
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
  const other = assistants.find((name) => name !== assistant)
  return (
    <Field orientation="horizontal">
      <Checkbox
        id="minutes-by"
        checked={chosen !== null}
        onCheckedChange={(on) => onChange(on === true ? assistant : null)}
      />
      <FieldContent>
        <FieldLabel htmlFor="minutes-by">
          続けて {NAMES[assistant]} で議事録を作る
        </FieldLabel>
        <FieldDescription>
          文字起こしとメモを送ります。音声は送りません
        </FieldDescription>
        {chosen && other && (
          <Button
            variant="ghost"
            size="sm"
            className="-ml-2.5 self-start"
            onClick={() => {
              rememberAssistant(other)
              onChange(other)
            }}
          >
            {NAMES[other]} に変える
          </Button>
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

function useRetry({ id }: Meeting, onChanged: () => Promise<void>) {
  const [state, setState] = useState<'idle' | 'asked' | 'failed'>('idle')
  const start = async () => {
    setState('asked')
    try {
      await retryTranscript(id)
      await onChanged()
      setState('idle')
    } catch (e) {
      console.error(e)
      setState('failed')
    }
  }
  return { state, start }
}

type Retry = ReturnType<typeof useRetry>

function RetryButton({ retry }: { retry: Retry }) {
  return (
    <Button onClick={retry.start} pending={retry.state === 'asked'}>
      もう一度文字起こしする
    </Button>
  )
}

function RetryError({ retry }: { retry: Retry }) {
  if (retry.state !== 'failed') return null
  return (
    <ErrorNote className="basis-full">
      文字起こしを始められませんでした。もう一度お試しください
    </ErrorNote>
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
      aria-label="文字起こしの進み具合"
      className="border-divider bg-background flex min-h-14 shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-t px-4 py-2"
    >
      {state === 'failed' && <StartError className="basis-full" />}
      <RetryError retry={retry} />
      <div className="flex min-w-0 flex-1 basis-48 flex-col gap-1.5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 text-sm">
          <span role="status" className="flex items-center gap-2">
            {transcript === 'failed' && <FailureIcon />}
            {transcript === 'failed'
              ? '文字起こしできませんでした'
              : isRunning
                ? '文字起こしをしています'
                : '文字起こしの順番を待っています'}
          </span>
          {isRunning && (
            <Facts className="tabular-nums">
              {remaining(meeting.remaining_seconds)}
            </Facts>
          )}
        </div>
        {isRunning && (
          <Progress
            aria-label="文字起こしの進み具合"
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
          pendingLabel="準備しています"
          onClick={record}
        >
          <MicrophoneIcon weight="fill" aria-hidden="true" />
          次の会議を録音する
        </Button>
      )}
    </footer>
  )
}

function remaining(seconds: number | null): string {
  if (seconds === null) return '残り時間を計算しています'
  return seconds < 60
    ? 'まもなく終わります'
    : `あと ${Math.ceil(seconds / 60)} 分ほど`
}
