import { Button } from '@artifactshare/ui/button'
import { Progress } from '@artifactshare/ui/progress'
import { DownloadSimpleIcon } from '@phosphor-icons/react'
import { type ReactNode, useState } from 'react'

import { type ModelState, type Setup, downloadEnglish } from './api'
import { keepFocus } from './keep-focus'
import { Done, ErrorNote, Heading } from './parts'
import { t } from './i18n/text.ts'

export function SpeechModels({
  setup: { model, english_model },
  onChanged,
}: {
  setup: Setup
  onChanged: () => Promise<void>
}) {
  const [state, setState] = useState<'idle' | 'asked' | 'failed'>('idle')
  const text = t().models
  const download = async () => {
    setState('asked')
    try {
      await downloadEnglish()
      await onChanged()
      setState('idle')
    } catch (e) {
      console.error(e)
      setState('failed')
    }
  }
  return (
    <section className="flex flex-col gap-3 text-sm">
      <div>
        <Heading>{text.title}</Heading>
        <p className="text-muted-foreground mt-3 text-pretty">{text.body}</p>
      </div>
      <ul className="border-divider border-t">
        <Language {...text.japanese}>
          <Download name={text.japanese.name} model={model} />
        </Language>
        <Language {...text.english}>
          {english_model.state === 'missing' ? (
            <Button
              variant="outline"
              size="sm"
              aria-label={text.downloadNamed(text.english.name)}
              ref={keepFocus}
              pending={state === 'asked'}
              onClick={download}
            >
              <DownloadSimpleIcon aria-hidden="true" />
              {text.download}
            </Button>
          ) : (
            <Download name={text.english.name} model={english_model} />
          )}
        </Language>
      </ul>
      {[model, english_model].some((one) => one.state === 'waiting') && (
        <p role="status" className="text-pretty">
          {text.stuckHint}
        </p>
      )}
      {state === 'failed' && <ErrorNote>{text.failed}</ErrorNote>}
    </section>
  )
}

function Language({
  name,
  model,
  size,
  children,
}: {
  name: string
  model: string
  size: string
  children: ReactNode
}) {
  return (
    <li className="border-divider flex min-h-16 flex-wrap items-center justify-between gap-x-4 gap-y-2 border-b py-3">
      <div className="min-w-0">
        <h3 className="font-semibold">{name}</h3>
        <p className="text-muted-foreground text-xs text-pretty">
          <span className="mr-2 tabular-nums">{size}</span>
          {model}
        </p>
      </div>
      {children}
    </li>
  )
}

function Download({ name, model }: { name: string; model: ModelState }) {
  const text = t().models
  if (model.state === 'ready') return <Done>{text.ready}</Done>
  const percent = Math.floor(model.share * 100)
  const isStuck = model.state === 'waiting'
  return (
    <div className="max-tablet:w-full flex w-44 flex-col gap-1.5">
      <p className="flex justify-between gap-2 text-xs">
        <span role="status">{isStuck ? text.stuck : text.downloading}</span>
        <span className="tabular-nums">{percent}%</span>
      </p>
      <Progress
        aria-label={text.progress(name)}
        className={isStuck ? 'opacity-40' : ''}
        value={percent}
      />
    </div>
  )
}
