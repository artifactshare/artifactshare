import { Button } from '@artifactshare/ui/button'
import { Progress } from '@artifactshare/ui/progress'
import { WarningIcon } from '@phosphor-icons/react'
import { type ReactNode, useState } from 'react'

import { type Setup, isSetUp, tryRecording } from './api'
import { MicError } from './mic-error'
import { Done, Heading } from './parts'

export function SetupSteps({
  setup,
  onTried,
}: {
  setup: Setup
  onTried: () => Promise<void>
}) {
  const { model, mic_heard } = setup
  if (isSetUp(setup)) return null
  return (
    <section>
      <Heading>はじめに</Heading>
      <ul className="border-divider mt-2 border-t">
        <Step name="マイクの確認" done={mic_heard}>
          <MicCheck onTried={onTried} />
        </Step>
        <Step name="文字起こしの準備" done={model.state === 'ready'}>
          {model.state !== 'ready' && (
            <>
              {model.state === 'waiting' ? (
                <div role="status" className="flex gap-1.5">
                  <WarningIcon
                    size={16}
                    className="text-warning mt-0.5 shrink-0"
                    aria-hidden="true"
                  />
                  <p className="text-pretty">
                    ダウンロードが止まっています。録音はできます。自動でやり直しています。続くときは、ネットワークと
                    PC の空き容量を確認してください
                  </p>
                </div>
              ) : (
                <p className="text-muted-foreground text-pretty">
                  約 470 MB をダウンロードしています。終わる前でも録音できます
                </p>
              )}
              <div className="mt-2 flex items-center gap-3">
                <Progress
                  aria-label="ダウンロードの進み具合"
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
        このアプリを開いておくと、Zoom、Teams、ブラウザの会議が始まったときに、録音するかを確認します。会議が終わると、録音は自動で止まります。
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
        {done ? <Done>完了しました</Done> : children}
      </div>
    </li>
  )
}

export function MicCheck({ onTried }: { onTried: () => Promise<void> }) {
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
          {state === 'trying'
            ? '確認しています。マイクや録音の許可を求められたら、許可してください'
            : 'マイクの音が入るかを確認します。ここで試した音声は保存しません'}
        </p>
        <Button
          variant="outline"
          size="sm"
          onClick={run}
          pending={state === 'trying'}
          pendingLabel="確認中"
        >
          確認する
        </Button>
      </div>
      {state === 'heard' && (
        <div role="status" className="mt-3">
          <Done>マイクの音が入りました</Done>
        </div>
      )}
      {state === 'silent' && (
        <MicError className="mt-3">
          マイクの音が入りませんでした。マイクがミュートになっていないか、このアプリにマイクが許可されているかを確認して、もう一度「確認する」を押してください
        </MicError>
      )}
      {state === 'failed' && (
        <MicError className="mt-3">
          マイクを使えませんでした。マイクがつながっているか、このアプリにマイクが許可されているかを確認して、もう一度「確認する」を押してください
        </MicError>
      )}
    </>
  )
}
