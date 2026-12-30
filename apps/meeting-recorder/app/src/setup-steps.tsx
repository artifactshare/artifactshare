import { Button } from '@artifactshare/ui/button'
import { Progress } from '@artifactshare/ui/progress'
import { WarningIcon } from '@phosphor-icons/react'
import { type ReactNode, useState } from 'react'

import { type Setup, isSetUp, tryRecording } from './api'
import { MicError } from './mic-error'
import { Done, Heading } from './parts'
import { t } from './i18n/text.ts'

export function SetupSteps({
  setup,
  onTried,
}: {
  setup: Setup
  onTried: () => Promise<void>
}) {
  const text = t().setup
  const { model, mic_heard } = setup
  if (isSetUp(setup)) return null
  return (
    <section>
      <Heading>{text.title}</Heading>
      <ul className="border-divider mt-2 border-t">
        <Step name={text.mic} done={mic_heard}>
          <MicCheck onTried={onTried} />
        </Step>
        <Step name={text.transcription} done={model.state === 'ready'}>
          {model.state !== 'ready' && (
            <>
              {model.state === 'waiting' ? (
                <div role="status" className="flex gap-1.5">
                  <WarningIcon
                    size={16}
                    className="text-warning mt-0.5 shrink-0"
                    aria-hidden="true"
                  />
                  <p className="text-pretty">{text.downloadStuck}</p>
                </div>
              ) : (
                <p className="text-muted-foreground text-pretty">
                  {text.downloading}
                </p>
              )}
              <div className="mt-2 flex items-center gap-3">
                <Progress
                  aria-label={text.progress}
                  className={model.state === 'waiting' ? 'opacity-40' : ''}
                  value={model.share * 100}
                />
                <span className="text-xs tabular-nums">
                  {Math.floor(model.share * 100)}%
                </span>
              </div>
            </>
          )}
        </Step>
      </ul>
      <p className="text-muted-foreground mt-3 max-w-[40em] text-sm text-pretty">
        {text.calls}
      </p>
    </section>
  )
}

function Step({
  name,
  done,
  children,
}: {
  name: string
  done: boolean
  children: ReactNode
}) {
  return (
    <li className="border-divider flex flex-wrap gap-x-4 gap-y-1 border-b py-3 text-sm">
      <h3 className="w-36 shrink-0 font-semibold">{name}</h3>
      <div className="min-w-0 flex-1 basis-72">
        {done ? <Done>{t().setup.done}</Done> : children}
      </div>
    </li>
  )
}

export function MicCheck({ onTried }: { onTried: () => Promise<void> }) {
  const text = t().setup
  const [state, setState] = useState<
    'idle' | 'trying' | 'heard' | 'silent' | 'failed'
  >('idle')
  const run = async () => {
    setState('trying')
    try {
      const heard = await tryRecording()
      await onTried()
      setState(heard ? 'heard' : 'silent')
    } catch (e) {
      console.error(e)
      setState('failed')
    }
  }
  return (
    <>
      <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-2">
        <p
          aria-live="polite"
          className="text-muted-foreground min-w-0 flex-1 basis-56 text-pretty"
        >
          {state === 'trying' ? text.trying : text.tryMic}
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={run}
          pending={state === 'trying'}
          pendingLabel={text.checking}
        >
          {' '}
          {text.check}
        </Button>
      </div>
      {state === 'heard' && (
        <div role="status" className="mt-3">
          <Done>{text.heard}</Done>
        </div>
      )}
      {state === 'silent' && (
        <MicError className="mt-3">{text.silent}</MicError>
      )}
      {state === 'failed' && (
        <MicError className="mt-3">{text.failed}</MicError>
      )}
    </>
  )
}
