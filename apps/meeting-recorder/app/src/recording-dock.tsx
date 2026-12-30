import { Button } from '@artifactshare/ui/button'
import { StopIcon } from '@phosphor-icons/react'
import { useState } from 'react'

import { type Assistant, type Recording, stopMeeting } from './api'
import { keepFocus } from './keep-focus'
import { MicError } from './mic-error'
import { ErrorNote, Facts } from './parts'
import { LevelMeter, RecordingTime } from './recording-bar'
import { NAMES, useAssistants } from './use-assistants'

export function RecordingDock({
  recording: { id, status },
  micIsSilent,
  beforeStop,
  onBack,
}: {
  recording: Recording
  micIsSilent: boolean
  beforeStop: ((minutesBy: Assistant | null) => Promise<void>) | undefined
  onBack: (() => void) | undefined
}) {
  const assistant = useAssistants()?.[0]
  const [stopping, setStopping] = useState<'minutes' | 'only'>()
  const [stopFailed, setStopFailed] = useState(false)
  const stop = async (minutesBy: Assistant | null) => {
    setStopping(minutesBy ? 'minutes' : 'only')
    setStopFailed(false)
    try {
      await beforeStop?.(minutesBy)
      await stopMeeting(id)
    } catch (e) {
      console.error(e)
      setStopping(undefined)
      setStopFailed(true)
    }
  }
  return (
    <footer
      ref={keepFocus}
      aria-label="録音"
      className="border-divider bg-surface-warm shrink-0 border-t"
    >
      {(micIsSilent || stopFailed) && (
        <div className="flex flex-col gap-2 px-4 pt-3">
          {micIsSilent && (
            <MicError>
              自分の声が入っていません。録音は続いています。マイクがミュートになっていないか、このアプリにマイクが許可されているかを確認してください
            </MicError>
          )}
          {stopFailed && (
            <ErrorNote>
              録音を終えられませんでした。もう一度押してください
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
        {onBack ? (
          <>
            <Facts className="max-tablet:order-2 min-w-0 flex-1 basis-40">
              録音中は音声を再生できません
            </Facts>
            <Button
              size="lg"
              className="ml-auto"
              variant="outline"
              onClick={onBack}
            >
              録音中の会議に戻る
            </Button>
          </>
        ) : (
          <StopButtons
            assistant={assistant}
            isReady={beforeStop !== undefined}
            stopping={stopping}
            onStop={stop}
          />
        )}
      </div>
    </footer>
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
          pendingLabel="録音を終了中"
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
          pendingLabel="録音を終了中"
          disabled={stopping === 'minutes'}
          onClick={() => onStop(null)}
        >
          議事録なしで終える
        </Button>
        <Button
          size="lg"
          className="px-4"
          pending={stopping === 'minutes'}
          pendingLabel="録音を終了中"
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
