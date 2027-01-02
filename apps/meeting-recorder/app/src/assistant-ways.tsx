import { Button } from '@artifactshare/ui/button'
import { RadioGroup, RadioGroupItem } from '@artifactshare/ui/radio-group'
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@artifactshare/ui/tabs'
import { type ReactNode, useState } from 'react'

import {
  type Assistant,
  type AssistantWay,
  type AssistantWays as Ways,
  type MissingAssistant,
  loadAssistantWays,
  openAssistantGuide,
} from './api'
import { focusOnce, useOnReturn } from './hooks'
import { records } from './i18n/records.ts'
import { t } from './i18n/text.ts'
import { CopyButton, DetailTop, Heading } from './parts'
import { CodeBlock, PromptText } from './prompt-text'
import { NAMES, keepUsual, usualFirst } from './use-assistants'

const TOOLS: Record<Assistant, string> = {
  claude: 'Claude Code',
  chatgpt: 'Codex',
  antigravity: 'Antigravity',
  grok: 'Grok Build',
  opencode: 'OpenCode',
}

export function useAssistantWays() {
  const [ways, setWays] = useState<Ways>()
  useOnReturn('ways', () =>
    loadAssistantWays().then(setWays).catch(console.error),
  )
  return ways
}

export function AssistantWays({
  ways,
  takesFocus,
  onOpen,
}: {
  ways: Ways | undefined
  takesFocus: boolean
  onOpen: () => void
}) {
  const text = t().ways
  const [chosen, setChosen] = useState<Assistant>()
  if (!ways)
    return (
      <section className="flex flex-col gap-3 text-sm">
        <Heading>{text.title}</Heading>
        <p role="status" className="text-muted-foreground text-pretty">
          {text.checking}
        </p>
      </section>
    )
  const { ready, missing } = ways
  const unready = missing.filter(({ need }) => need !== 'install')
  const absent = missing.filter(({ need }) => need === 'install')
  const usual = chosen ?? usualFirst(ready.map((way) => way.assistant))[0]
  const choose = (assistant: Assistant) => {
    keepUsual(assistant)
    setChosen(assistant)
  }
  const hasChoice = ready.length > 1
  const about = hasChoice
    ? text.choose
    : usual
      ? text.only(NAMES[usual])
      : text.none
  return (
    <section className="flex flex-col gap-3 text-sm">
      <div>
        <Heading>{text.title}</Heading>
        <p
          role={ready.length ? undefined : 'status'}
          className="text-muted-foreground mt-3 text-pretty"
        >
          {about}
        </p>
      </div>
      <div className="border-divider border-t empty:hidden">
        {hasChoice ? (
          <RadioGroup
            aria-label={text.usual}
            value={usual}
            onValueChange={(value) => choose(value as Assistant)}
            className="gap-0"
          >
            {ready.map((way) => (
              <label key={way.assistant} className={ROW}>
                <RadioGroupItem
                  value={way.assistant}
                  aria-label={NAMES[way.assistant]}
                  aria-describedby={modelId(way)}
                />
                <Line assistant={way.assistant}>
                  <span id={modelId(way)} className="min-w-0">
                    <Model way={way} />
                  </span>
                </Line>
              </label>
            ))}
          </RadioGroup>
        ) : (
          ready.map((way) => (
            <div key={way.assistant} className={ROW}>
              <Line assistant={way.assistant}>
                <Model way={way} />
              </Line>
            </div>
          ))
        )}
        {unready.map((way) => (
          <div key={way.assistant} className={ROW}>
            {hasChoice && <span className="size-4 shrink-0" />}
            <Line assistant={way.assistant}>
              <Remedy way={way} />
            </Line>
          </div>
        ))}
      </div>
      {absent.length > 0 && (
        <p className="text-muted-foreground flex flex-wrap gap-x-3 gap-y-1">
          <span>{text.absent}</span>
          {absent.map(({ assistant }) => (
            <GuideLink key={assistant} assistant={assistant}>
              {fullName(assistant)}
            </GuideLink>
          ))}
        </p>
      )}
      {ready.length > 0 && (
        <div>
          <Button
            ref={takesFocus ? focusOnce : undefined}
            variant="outline"
            onClick={onOpen}
          >
            {text.open}
          </Button>
        </div>
      )}
    </section>
  )
}

const ROW = 'border-divider flex items-center gap-3 border-b py-3'
const fullName = (assistant: Assistant) =>
  NAMES[assistant] === TOOLS[assistant]
    ? NAMES[assistant]
    : t().common.withNote(NAMES[assistant], TOOLS[assistant])
const modelId = ({ assistant }: AssistantWay) => `model-of-${assistant}`

function Line({
  assistant,
  children,
}: {
  assistant: Assistant
  children: ReactNode
}) {
  const [name, tool] = [NAMES[assistant], TOOLS[assistant]]
  return (
    <span className="flex min-w-0 flex-1 flex-wrap items-center justify-between gap-x-4 gap-y-1">
      <span>
        <span className="block font-semibold">{name}</span>
        {tool !== name && (
          <span className="text-muted-foreground block text-xs">{tool}</span>
        )}
      </span>
      {children}
    </span>
  )
}

function Remedy({ way }: { way: MissingAssistant }) {
  const text = t().ways
  const { assistant, need, command } = way
  if (need === 'install') return null
  return (
    <span className="flex min-w-0 items-center gap-2">
      <span className="text-right">
        <span className="block">{text.needs[need]}</span>
        <span className="text-muted-foreground block text-xs">
          {command ? (
            text.inTerminal(<code className="font-mono">{command}</code>)
          ) : (
            <GuideLink assistant={assistant}>{text.guide}</GuideLink>
          )}
        </span>
      </span>
      {command && (
        <CopyButton icon label={text.copyCommand} text={() => command} />
      )}
    </span>
  )
}

function GuideLink({
  assistant,
  children,
}: {
  assistant: Assistant
  children: ReactNode
}) {
  return (
    <button
      type="button"
      className="text-link hover:text-link-hover cursor-pointer underline underline-offset-3"
      onClick={() => openAssistantGuide(assistant).catch(console.error)}
    >
      {children}
    </button>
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
      <DetailTop title={text.details} onBack={onBack} />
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
