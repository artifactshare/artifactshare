import { Button } from '@artifactshare/ui/button'
import { RadioGroup, RadioGroupItem } from '@artifactshare/ui/radio-group'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@artifactshare/ui/tabs'
import { ArrowLeftIcon } from '@phosphor-icons/react'
import { useState } from 'react'

import { type Assistant, type AssistantWay, loadAssistantWays } from './api'
import { focusOnce, useLoad } from './hooks'
import { records } from './i18n/records.ts'
import { t } from './i18n/text.ts'
import { CopyButton, Heading } from './parts'
import { CodeBlock, PromptText } from './prompt-text'
import { NAMES, keepUsual, usualFirst } from './use-assistants'

const TOOLS: Record<Assistant, string> = {
  claude: 'Claude Code',
  chatgpt: 'Codex',
  opencode: 'OpenCode',
}

export function useAssistantWays() {
  const [ways, setWays] = useState<AssistantWay[]>()
  useLoad('ways', loadAssistantWays, setWays, console.error)
  return ways
}

export function AssistantWays({
  ways,
  takesFocus,
  onOpen,
}: {
  ways: AssistantWay[] | undefined
  takesFocus: boolean
  onOpen: () => void
}) {
  const text = t().ways
  const [chosen, setChosen] = useState<Assistant>()
  if (!ways?.length)
    return (
      <section className="flex flex-col gap-3 text-sm">
        <Heading>{text.title}</Heading>
        <p role="status" className="text-muted-foreground text-pretty">
          {ways ? text.none : text.checking}
        </p>
      </section>
    )
  const usual = chosen ?? usualFirst(ways.map((way) => way.assistant))[0]
  const choose = (assistant: Assistant) => {
    keepUsual(assistant)
    setChosen(assistant)
  }
  const hasChoice = ways.length > 1
  return (
    <section className="flex flex-col gap-3 text-sm">
      <div>
        <Heading>{text.title}</Heading>
        <p className="text-muted-foreground mt-3 text-pretty">
          {hasChoice ? text.choose : text.only}
        </p>
      </div>
      {hasChoice ? (
        <RadioGroup
          aria-label={text.usual}
          value={usual}
          onValueChange={(value) => choose(value as Assistant)}
          className="border-divider gap-0 border-t"
        >
          {ways.map((way) => (
            <label key={way.assistant} className={ROW}>
              <RadioGroupItem
                value={way.assistant}
                aria-label={NAMES[way.assistant]}
                aria-describedby={modelId(way)}
              />
              <Facets way={way} />
            </label>
          ))}
        </RadioGroup>
      ) : (
        ways.map((way) => (
          <div key={way.assistant} className={`${ROW} border-t`}>
            <Facets way={way} />
          </div>
        ))
      )}
      <div>
        <Button
          ref={takesFocus ? focusOnce : undefined}
          variant="outline"
          onClick={onOpen}
        >
          {text.open}
        </Button>
      </div>
    </section>
  )
}

const ROW = 'border-divider flex items-center gap-3 border-b py-3'
const modelId = ({ assistant }: AssistantWay) => `model-of-${assistant}`

function Facets({ way }: { way: AssistantWay }) {
  const [name, tool] = [NAMES[way.assistant], TOOLS[way.assistant]]
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <span>
        <span className="block font-semibold">{name}</span>
        {tool !== name && (
          <span className="text-muted-foreground block text-xs">{tool}</span>
        )}
      </span>
      <span id={modelId(way)} className="min-w-0">
        <Model way={way} />
      </span>
    </span>
  )
}

function Model({ way: { model, last } }: { way: AssistantWay }) {
  const text = t().ways
  if (model) return <span className="wrap-anywhere">{text.set(model)}</span>
  if (!last)
    return <span className="text-muted-foreground text-xs">{text.unused}</span>
  return (
    <span className="block text-right">
      <span className="block wrap-anywhere">
        {last.model ? text.last(last.model) : text.untold}
      </span>
      <span className="text-muted-foreground block text-xs">
        {text.effort(last.effort ?? undefined)}
      </span>
    </span>
  )
}

export function AssistantPrompts({
  ways,
  onBack,
}: {
  ways: AssistantWay[]
  onBack: () => void
}) {
  const text = t().ways
  const { transcript, minutes, words, last } = text.slots
  const slots = [transcript, minutes, words, last.words, last.say]
  const prompts = {
    writing: records().writingRequest(transcript, true),
    revising: records().revisionRequest(transcript, minutes, words, last),
  }
  return (
    <>
      <Button variant="ghost" className="-ml-2.5 self-start" onClick={onBack}>
        <ArrowLeftIcon aria-hidden="true" />
        {t().settings.title}
      </Button>
      <h1
        ref={focusOnce}
        tabIndex={-1}
        className="mt-4 text-2xl leading-(--lh-snug) font-semibold outline-none"
      >
        {text.details}
      </h1>
      <Tabs defaultValue="writing" className="mt-6 gap-6">
        <TabsList>
          <TabsTrigger value="writing" className="px-3">
            {text.writing}
          </TabsTrigger>
          <TabsTrigger value="revising" className="px-3">
            {text.revising}
          </TabsTrigger>
          <TabsTrigger value="commands" className="px-3">
            {text.commands}
          </TabsTrigger>
        </TabsList>
        {(['writing', 'revising'] as const).map((name) => (
          <TabsContent key={name} value={name} className="flex flex-col gap-6">
            <Intro
              body={text.about[name]}
              copy={text.copyPrompt}
              text={prompts[name]}
            />
            <PromptText text={prompts[name]} slots={slots} />
          </TabsContent>
        ))}
        <TabsContent value="commands" className="flex flex-col gap-8">
          <p className="text-muted-foreground text-pretty">
            {text.about.commands}
          </p>
          {ways.map(({ assistant, command }) => (
            <section key={assistant} className="flex flex-col gap-2">
              <div className="flex items-center justify-between gap-4">
                <h2 className="font-semibold">{TOOLS[assistant]}</h2>
                <CopyButton
                  size="sm"
                  label={text.copyCommand}
                  text={() => command}
                />
              </div>
              <CodeBlock>{command.replaceAll(' --', ' \\\n  --')}</CodeBlock>
            </section>
          ))}
        </TabsContent>
      </Tabs>
    </>
  )
}

function Intro({
  body,
  copy,
  text,
}: {
  body: string
  copy: string
  text: string
}) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
      <p className="text-muted-foreground min-w-0 flex-1 basis-72 text-pretty">
        {body}
      </p>
      <CopyButton size="sm" label={copy} text={() => text} />
    </div>
  )
}
