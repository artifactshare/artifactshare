import { Button } from '@artifactshare/ui/button'
import { Progress } from '@artifactshare/ui/progress'
import { type ReactNode, useState } from 'react'

import { type Setup, tryRecording } from './api'
import { Done, ErrorNote, Heading } from './parts'

export function SetupSteps({
  setup,
  onTried,
}: {
  setup: Setup
  onTried: () => Promise<void>
}) {
  const { model, mic_heard } = setup
  if (model.state === 'ready' && mic_heard) return null
  return (
    <section>
      <Heading>はじめに</Heading>
      <ul className="border-divider mt-2 border-t">
        <Step name="録音の確認" done={mic_heard}>
          <TryRecording onTried={onTried} />
        </Step>
        <Step name="文字起こしの準備" done={model.state === 'ready'}>
          {model.state !== 'ready' && (
            <>
              <p className="text-muted-foreground text-pretty">
                {model.state === 'waiting'
                  ? 'ダウンロードが止まっています。ネットワークと PC の空き容量を確認してください。自動でやり直します'
                  : '約 470 MB をダウンロードしています。終わる前でも録音できます'}
              </p>
              <div className="mt-2 flex items-center gap-3">
                <Progress
                  aria-label="ダウンロードの進み具合"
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

function TryRecording({ onTried }: { onTried: () => Promise<void> }) {
  const [state, setState] = useState<'idle' | 'trying' | 'silent' | 'failed'>(
    'idle',
  )
  const run = async () => {
    setState('trying')
    try {
      const heard = await tryRecording()
      await onTried()
      setState(heard ? 'idle' : 'silent')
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
            ? '確認しています。録音してよいか聞かれたら、許可してください'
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
      {state === 'silent' && (
        <ErrorNote className="mt-3">
          マイクの音が入りませんでした。PC
          の設定でマイクが許可されているか、ミュートになっていないかを確認してから、もう一度お試しください
        </ErrorNote>
      )}
      {state === 'failed' && (
        <ErrorNote className="mt-3">
          録音を始められませんでした。もう一度お試しください
        </ErrorNote>
      )}
    </>
  )
}
