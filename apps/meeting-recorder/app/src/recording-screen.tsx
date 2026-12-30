import { Button } from '@artifactshare/ui/button'
import { Field, FieldLabel } from '@artifactshare/ui/field'
import { StopIcon } from '@phosphor-icons/react'
import { useState } from 'react'

import { type Assistant, type Meeting, type Status, stopMeeting } from './api'
import type { Access } from './companies'
import { CompanyField } from './company-field'
import { OpenTodos, useFollowed } from './follow'
import { startedAt } from './format'
import { useStaysTrue } from './hooks'
import { ConsentButton } from './new-meeting-screen'
import { UploadField } from './pages'
import {
  ErrorNote,
  Facts,
  MemoField,
  Page,
  TitleField,
  useNotes,
} from './parts'
import { LevelMeter, RecordingTime } from './recording-bar'
import { PreviousField } from './previous-field'
import { Bar, Brand } from './sidebar'
import { NAMES, useAssistants } from './use-assistants'

type Recording = Extract<Status, { state: 'recording' }>

const SILENT_MIC_MS = 10_000

export function RecordingScreen({
  meeting,
  meetings,
  status,
  access,
  onChanged,
}: {
  meeting: Meeting
  meetings: Meeting[]
  status: Recording
  access: Access
  onChanged: () => Promise<void>
}) {
  const { notes, change, flush, reload, error } = useNotes(meeting.id)
  const followed = useFollowed(meeting.id, notes)
  const assistant = useAssistants()?.[0]
  const [stopping, setStopping] = useState<'minutes' | 'only'>()
  const [stopFailed, setStopFailed] = useState(false)
  const micIsSilent = useStaysTrue(status.mic_level === 0, SILENT_MIC_MS)

  const stop = async (minutesBy: Assistant | null) => {
    setStopping(minutesBy ? 'minutes' : 'only')
    setStopFailed(false)
    try {
      change({ minutes_by: minutesBy })
      await flush()
      await stopMeeting(meeting.id)
    } catch (e) {
      console.error(e)
      setStopping(undefined)
      setStopFailed(true)
    }
  }

  const onBelongs = async () => {
    await Promise.all([reload(), onChanged()])
  }
  return (
    <div className="flex h-full flex-col">
      <Bar>
        <Brand />
        <div className="ml-auto">
          <ConsentButton
            size="sm"
            hasPages={access.hasPages && notes?.uploads === true}
          />
        </div>
      </Bar>
      <Page className="flex flex-col gap-6">
        <div>
          <TitleField
            notes={notes}
            meeting={meeting}
            onChange={(title) => change({ title })}
          />
          <Facts className="mt-1">
            {startedAt(meeting.id)} から。ウィンドウを閉じても録音は続きます
          </Facts>
          <PreviousField
            meeting={meeting}
            meetings={meetings}
            access={access}
            notes={notes}
            onScreen="shared"
            beforeChange={flush}
            onChanged={onBelongs}
          />
          <CompanyField
            meeting={meeting}
            meetings={meetings}
            access={access}
            beforeChange={flush}
            onChanged={onBelongs}
          />
        </div>
        <OpenTodos todos={followed?.todos ?? []} />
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
      <footer
        aria-label="録音"
        className="border-divider bg-surface-warm shrink-0 border-t"
      >
        {(micIsSilent || stopFailed) && (
          <div className="flex flex-col gap-2 px-4 pt-3">
            {micIsSilent && (
              <ErrorNote>
                マイクの音が入っていません。マイクがミュートになっていないか、録音が許可されているかを確認してください
              </ErrorNote>
            )}
            {stopFailed && (
              <ErrorNote>
                録音を止められませんでした。もう一度押してください
              </ErrorNote>
            )}
          </div>
        )}
        <div className="flex min-h-16 flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
          <RecordingTime seconds={status.seconds} />
          <div className="max-nav:order-1 max-nav:w-full flex gap-6">
            <LevelMeter name="自分" level={status.mic_level} />
            <LevelMeter name="相手" level={status.system_level} />
          </div>
          <StopButtons
            assistant={assistant}
            isReady={notes !== undefined}
            stopping={stopping}
            onStop={stop}
          />
        </div>
      </footer>
    </div>
  )
}

function StopButtons({
  assistant,
  isReady,
  stopping,
  onStop,
}: {
  assistant: Assistant | undefined
  isReady: boolean
  stopping: 'minutes' | 'only' | undefined
  onStop: (minutesBy: Assistant | null) => void
}) {
  if (!assistant)
    return (
      <>
        <Facts className="max-tablet:hidden min-w-0 flex-1 basis-40">
          文字起こしは、録音を終えたあとに始めます
        </Facts>
        <Button
          size="lg"
          className="ml-auto px-4"
          pending={stopping !== undefined}
          pendingLabel="終了しています"
          onClick={() => onStop(null)}
        >
          <StopIcon weight="fill" aria-hidden="true" />
          録音を終える
        </Button>
      </>
    )
  return (
    <>
      <Facts
        id="stop-hint"
        className="max-tablet:order-2 max-tablet:basis-full min-w-0 flex-1 basis-40"
      >
        議事録を作るとき、{NAMES[assistant]}{' '}
        に文字起こしとメモを送ります。音声は送りません
      </Facts>
      <div className="max-tablet:order-3 ml-auto flex flex-wrap items-center gap-2">
        <Button
          size="lg"
          variant="ghost"
          pending={stopping === 'only'}
          pendingLabel="終了しています"
          disabled={stopping === 'minutes'}
          onClick={() => onStop(null)}
        >
          議事録なしで終える
        </Button>
        <Button
          size="lg"
          className="px-4"
          pending={stopping === 'minutes'}
          pendingLabel="終了しています"
          disabled={stopping === 'only' || !isReady}
          aria-describedby="stop-hint"
          onClick={() => onStop(assistant)}
        >
          <StopIcon weight="fill" aria-hidden="true" />
          終えて議事録を作る
        </Button>
      </div>
    </>
  )
}
