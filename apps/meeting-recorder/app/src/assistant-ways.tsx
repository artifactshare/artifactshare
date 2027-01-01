import { Fragment, useState } from 'react'

import { type Assistant, type AssistantWay, loadAssistantWays } from './api'
import { useLoad } from './hooks'
import { records } from './i18n/records.ts'
import { t } from './i18n/text.ts'
import { Folded, Heading, Prompt } from './parts'
import { NAMES } from './use-assistants'

const TOOLS: Record<Assistant, string> = {
  claude: 'Claude Code',
  chatgpt: 'Codex',
}

export function AssistantWays() {
  const [ways, setWays] = useState<AssistantWay[]>([])
  useLoad('ways', loadAssistantWays, setWays, console.error)
  if (ways.length === 0) return null
  const text = t().ways
  const { transcript, minutes, words, last } = text.filled
  return (
    <section className="flex flex-col">
      <Heading>{text.title}</Heading>
      <p className="text-muted-foreground mt-3 mb-4 text-sm text-pretty">
        {text.body}
      </p>
      <Folded title={text.models}>
        <ul className="mb-4 flex flex-col gap-4">
          {ways.map((way) => (
            <Way key={way.assistant} {...way} />
          ))}
        </ul>
      </Folded>
      <Folded title={text.writing}>
        <div className="mb-4">
          <Prompt
            text={records().writingRequest(transcript, true)}
            isWhole
            label={text.copy}
          />
        </div>
      </Folded>
      <Folded title={text.revising}>
        <Prompt
          text={records().revisionRequest(transcript, minutes, words, last)}
          isWhole
          label={text.copy}
        />
      </Folded>
    </section>
  )
}

function Way({ assistant, command, last }: AssistantWay) {
  const text = t().ways
  return (
    <li className="text-sm">
      <h3 className="mb-1 font-semibold">
        {text.tool(NAMES[assistant], TOOLS[assistant])}
      </h3>
      <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
        <dt className="text-muted-foreground">{text.model}</dt>
        <dd className="wrap-anywhere">
          {last ? (last.model ?? text.untold) : text.unused}
        </dd>
        <dt className="text-muted-foreground">{text.effort}</dt>
        <dd>{text.unset(last?.effort ?? undefined)}</dd>
        <dt className="text-muted-foreground">{text.command}</dt>
        <dd className="font-mono text-xs leading-(--lh-prose) wrap-anywhere">
          {command.split(/ (?=-)/).map((option) => (
            <Fragment key={option}>
              <span className="inline-block">{option}</span>{' '}
            </Fragment>
          ))}
        </dd>
      </dl>
    </li>
  )
}
