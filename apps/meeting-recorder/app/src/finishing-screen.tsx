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
  retryTranscript,
  startMeeting,
  takeBackTranscript,
} from './api'
import type { Access } from './companies'
import { CompanyField } from './company-field'
import { duration, startedAt, titleOf } from './format'
import { UploadField } from './pages'
import {
  ErrorNote,
  Facts,
  Heading,
  Lead,
  MemoField,
  Page,
  TitleField,
  useNotes,
} from './parts'
import { MeetingBar } from './sidebar'
import { NAMES, rememberAssistant, useAssistants } from './use-assistants'

export function FinishingScreen({
  meeting,
  meetings,
  hasArrived,
  modelReady,
  access,
  onChanged,
}: {
  meeting: Meeting
  meetings: Meeting[]
  hasArrived: boolean
  modelReady: boolean
  access: Access
  onChanged: () => Promise<void>
}) {
  const { notes, change, flush, reload, error } = useNotes(meeting.id)
  const assistants = useAssistants() ?? []
  const [asked, setAsked] = useState<'retry' | 'take-back'>()
  const [failure, setFailure] = useState<string>()
  const ask = async (what: 'retry' | 'take-back') => {
    setAsked(what)
    setFailure(undefined)
    try {
      await (what === 'retry' ? retryTranscript : takeBackTranscript)(
        meeting.id,
      )
      await onChanged()
    } catch (e) {
      console.error(e)
      setFailure(
        what === 'retry' ? 'やり直せませんでした' : '元に戻せませんでした',
      )
    }
    setAsked(undefined)
  }
  const back = meeting.has_previous && (
    <Button
      variant="outline"
      onClick={() => ask('take-back')}
      pending={asked === 'take-back'}
      disabled={!!asked}
    >
      前の文字起こしに戻す
    </Button>
  )

  return (
    <>
      <MeetingBar />
      <Page
        className="flex flex-col gap-8"
        title={titleOf(meeting)}
        hasArrived={hasArrived}
      >
        <div>
          <TitleField
            notes={notes}
            meeting={meeting}
            onChange={(title) => change({ title })}
          />
          <Facts className="mt-1">
            {startedAt(meeting.id)}
            {meeting.seconds !== null && `、${duration(meeting.seconds)}`}
          </Facts>
          <CompanyField
            meeting={meeting}
            meetings={meetings}
            access={access}
            beforeChange={flush}
            onChanged={async () => {
              await Promise.all([reload(), onChanged()])
            }}
          />
        </div>
        <section className="flex flex-col items-start gap-3">
          {meeting.failure ? (
            <>
              <Heading className="flex items-center gap-2">
                <WarningCircleIcon
                  size={20}
                  className="text-destructive shrink-0"
                  aria-hidden="true"
                />
                文字起こしできませんでした
              </Heading>
              <Lead>
                録音{meeting.has_previous && 'と前の文字起こし'}
                は残っています。ほかのアプリを閉じてから、もう一度お試しください。
              </Lead>
              <div className="flex flex-wrap gap-2">
                <Button
                  onClick={() => ask('retry')}
                  pending={asked === 'retry'}
                  disabled={!!asked}
                >
                  やり直す
                </Button>
                {back}
              </div>
              <details className="text-muted-foreground w-full text-sm">
                <summary className="cursor-pointer">詳細</summary>
                <pre className="bg-muted mt-2 max-h-48 overflow-auto rounded-[var(--r-md)] p-3 text-xs whitespace-pre-wrap">
                  {meeting.failure}
                </pre>
              </details>
            </>
          ) : meeting.status.state !== 'transcribing' ? (
            <>
              <Heading>文字起こしの順番を待っています</Heading>
              <Lead>
                録音は保存してあります。
                {modelReady
                  ? '前の会議が終わりしだい'
                  : '文字起こしの準備が終わりしだい'}
                、自動で始めます。
              </Lead>
              {back}
            </>
          ) : (
            <>
              <div className="flex w-full flex-wrap items-baseline justify-between gap-x-4">
                <Heading>文字起こしをしています</Heading>
                <span className="text-muted-foreground text-sm tabular-nums">
                  {remaining(meeting.remaining_seconds)}
                </span>
              </div>
              <Progress
                aria-label="文字起こしの進み具合"
                value={meeting.status.progress * 100}
              />
              <Lead>
                録音は保存してあります。ほかの画面に移っても続きます。アプリを終了すると、次に開いたときに最初からやり直します。
              </Lead>
              {back}
            </>
          )}
          <AfterTranscript
            assistants={assistants}
            chosen={notes?.minutes_by ?? null}
            onChange={(minutes_by) => change({ minutes_by })}
          />
          {!meeting.failure && <NextRecording onStarted={onChanged} />}
          {failure && <ErrorNote>{failure}。もう一度お試しください</ErrorNote>}
        </section>
        <Field>
          <FieldLabel htmlFor="memo" className="font-semibold">
            メモ
          </FieldLabel>
          <MemoField
            id="memo"
            notes={notes}
            onChange={(memo) => change({ memo })}
            error={error}
          />
        </Field>
        {access.hasPages && (
          <UploadField
            meeting={meeting}
            access={access}
            notes={notes}
            onChange={change}
          />
        )}
      </Page>
    </>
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

function NextRecording({ onStarted }: { onStarted: () => Promise<void> }) {
  const [state, setState] = useState<'idle' | 'starting' | 'failed'>('idle')
  const start = async () => {
    setState('starting')
    try {
      await startMeeting()
      await onStarted()
      setState('idle')
    } catch (e) {
      console.error(e)
      setState('failed')
    }
  }
  return (
    <>
      <Button
        variant="outline"
        pending={state === 'starting'}
        pendingLabel="準備しています"
        onClick={start}
      >
        <MicrophoneIcon weight="fill" aria-hidden="true" />
        次の会議を録音する
      </Button>
      {state === 'failed' && (
        <ErrorNote>
          録音を始められませんでした。もう一度お試しください
        </ErrorNote>
      )}
    </>
  )
}

function remaining(seconds: number | null): string {
  if (seconds === null) return '残り時間を計算しています'
  return seconds < 60
    ? 'まもなく終わります'
    : `あと ${Math.ceil(seconds / 60)} 分ほど`
}
