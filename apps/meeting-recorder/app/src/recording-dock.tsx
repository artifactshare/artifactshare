import { Button } from '@artifactshare/ui/button'
import { StopIcon } from '@phosphor-icons/react'
import { useState } from 'react'

import { type Assistant, type Recording, stopMeeting } from './api'
import { keepFocus } from './keep-focus'
import { MicError } from './mic-error'
import { ErrorNote, Facts } from './parts'
import { LevelMeter, RecordingTime } from './recording-bar'
import { NAMES, useAssistants } from './use-assistants'
import { t } from './i18n/text.ts'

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
      aria-label={t().record.label}
      className="border-divider bg-surface-warm shrink-0 border-t"
    >
      {(micIsSilent || stopFailed) && (
        <div className="flex flex-col gap-2 px-4 pt-3">
          {micIsSilent && <MicError>{t().record.micSilent}</MicError>}
          {stopFailed && <ErrorNote>{t().record.stopFailed}</ErrorNote>}
        </div>
      )}
      <div className="flex min-h-16 flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3">
        <RecordingTime seconds={status.seconds} />
        <div className="max-nav:order-1 max-nav:w-full flex gap-6">
          <LevelMeter of="me" level={status.mic_level} />
          <LevelMeter of="others" level={status.system_level} />
        </div>
        {onBack ? (
          <>
            <Facts className="max-tablet:order-2 min-w-0 flex-1 basis-40">
              {t().record.noPlayback}
            </Facts>
            <Button
              size="lg"
              className="ml-auto"
              variant="outline"
              onClick={onBack}
            >
              {t().record.back}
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
          {t().record.transcribesLater}
        </Facts>
        <Button
          size="lg"
          className="ml-auto px-4"
          pending={stopping !== undefined}
          pendingLabel={t().record.stopping}
          onClick={() => onStop(null)}
        >
          <StopIcon weight="fill" aria-hidden="true" />
          {t().record.stop}{' '}
        </Button>
      </>
    )
  return (
    <>
      <Facts
        id="stop-hint"
        className="max-tablet:order-2 max-tablet:basis-full min-w-0 flex-1 basis-40"
      >
        {t().record.stopHint(NAMES[assistant])}
      </Facts>
      <div className="max-tablet:order-3 ml-auto flex flex-wrap-reverse items-center justify-end gap-2">
        <Button
          size="lg"
          variant="ghost"
          pending={stopping === 'only'}
          pendingLabel={t().record.stopping}
          disabled={stopping === 'minutes'}
          onClick={() => onStop(null)}
        >
          {t().record.stopOnly}
        </Button>
        <Button
          size="lg"
          className="px-4"
          pending={stopping === 'minutes'}
          pendingLabel={t().record.stopping}
          disabled={stopping === 'only' || !isReady}
          aria-describedby="stop-hint"
          onClick={() => onStop(assistant)}
        >
          <StopIcon weight="fill" aria-hidden="true" />
          {t().record.stopAndWrite}
        </Button>
      </div>
    </>
  )
}
