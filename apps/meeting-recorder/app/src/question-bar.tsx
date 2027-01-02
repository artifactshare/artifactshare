import { Button } from '@artifactshare/ui/button'
import { IconButton } from '@artifactshare/ui/icon-button'
import { Input } from '@artifactshare/ui/input'
import { PlayIcon, XIcon } from '@phosphor-icons/react'
import { type ReactNode, useRef, useState } from 'react'

import type { Minutes, MinutesView, Question, Segment } from './api'
import { clock, secondsAt } from './format'
import { bringIntoView, keepFocus } from './keep-focus'
import { Facts } from './parts'
import {
  type Answer,
  answered,
  openQuestions,
  preview,
  takenBack,
} from './questions'
import { isComposing } from './typing'
import { useAssistants } from './use-assistants'
import { t } from './i18n/text.ts'

export function useQuestions({
  view,
  isLocked,
  change,
}: {
  view: MinutesView | undefined
  isLocked: boolean
  change: (change: (minutes: Minutes) => Minutes) => void
}) {
  const minutes = isLocked ? undefined : (view?.minutes ?? undefined)
  const [isLater, setIsLater] = useState(false)
  const [given, setGiven] = useState<Answer[]>([])
  const [draft, setDraft] = useState<{ for: string; text: string }>()
  const hasActed = useRef(false)
  if (isLocked && given.length > 0) setGiven([])
  const open = minutes ? openQuestions(minutes) : []
  const last = given.at(-1)
  const current = isLater ? undefined : open[0]
  const key = current && keyOf(current)
  return {
    open,
    current,
    draft: draft && draft.for === key ? draft.text : undefined,
    write: (text: string | undefined) =>
      setDraft(
        key === undefined || text === undefined
          ? undefined
          : { for: key, text },
      ),
    previewOf: (question: Question, answer: string) =>
      minutes && preview(minutes, question, answer),
    answer: (question: Question, answer: string) => {
      if (!minutes) return
      hasActed.current = true
      setDraft(undefined)
      change((m) => answered(m, question, answer))
      setGiven([...given, { question, answer, before: minutes }])
    },
    takeBack:
      last &&
      (() => {
        hasActed.current = true
        change((m) => takenBack(m, last))
        setGiven(given.slice(0, -1))
        setIsLater(false)
      }),
    putOff: () => setIsLater(true),
    resume: () => {
      hasActed.current = true
      setIsLater(false)
    },
    close: () => setGiven([]),
    // agent-allow(comment): a question that comes up while the user types must not take the focus
    arriveAt: (ask: HTMLElement | null) => {
      if (!ask || !hasActed.current) return
      hasActed.current = false
      ask.focus({ preventScroll: true })
      showPlace()
    },
  }
}

const keyOf = ({ ask, was }: Question) => `${ask}${was}`

type Questions = ReturnType<typeof useQuestions>

export function QuestionBar(props: {
  questions: Questions
  segments: Segment[]
  nameOf: (segment: Segment) => string
  onPlay: ((seconds: number) => void) | undefined
  onWords: () => void
}) {
  const { open, current, takeBack, resume, close } = props.questions
  const text = t().questions
  const count = text.count(open.length)
  return (
    <>
      <p role="status" className="sr-only">
        {open.length > 0 && count}
      </p>
      {current ? (
        <Asking key={keyOf(current)} {...props} current={current} />
      ) : open.length > 0 ? (
        <Bar key="later">
          <Line text={count} details={text.laterHint}>
            <TakeBack onClick={takeBack} />
            <Button variant="outline" ref={keepFocus} onClick={resume}>
              {text.resume}
            </Button>
          </Line>
        </Bar>
      ) : (
        takeBack && (
          <Bar key="over">
            <Line text={text.over}>
              <TakeBack onClick={takeBack} />
              <IconButton
                icon={XIcon}
                size="md"
                aria-label={t().common.close}
                onClick={close}
              />
            </Line>
          </Bar>
        )
      )}
    </>
  )
}

function TakeBack({ onClick }: { onClick: (() => void) | undefined }) {
  return (
    onClick && (
      <Button variant="ghost" ref={keepFocus} onClick={onClick}>
        {t().questions.takeBack}
      </Button>
    )
  )
}

function Asking({
  questions: {
    open,
    arriveAt,
    previewOf,
    answer,
    takeBack,
    putOff,
    draft,
    write,
  },
  current,
  segments,
  nameOf,
  onPlay,
  onWords,
}: Parameters<typeof QuestionBar>[0] & { current: Question }) {
  const canAsk = !!useAssistants()?.length
  return (
    <Bar>
      <div className="flex items-center justify-between gap-4">
        <Facts>{t().questions.left(open.length)}</Facts>
        <span className="text-muted-foreground -mr-2 flex">
          <Button variant="ghost" size="xs" onClick={showPlace}>
            {t().questions.showPlace}
          </Button>
          {canAsk && (
            <Button
              variant="ghost"
              size="xs"
              ref={keepFocus}
              onClick={() => {
                onWords()
                putOff()
              }}
            >
              {t().questions.askElse}
            </Button>
          )}
        </span>
      </div>
      <p
        ref={arriveAt}
        tabIndex={-1}
        className="font-semibold text-pretty wrap-anywhere outline-none"
      >
        {current.ask}
      </p>
      <Said
        at={current.at}
        segments={segments}
        nameOf={nameOf}
        onPlay={onPlay}
      />
      <Answers
        question={current}
        previewOf={(text) => previewOf(current, text)}
        onAnswer={(text) => answer(current, text)}
        draft={draft}
        onWrite={write}
        onLater={putOff}
        onTakeBack={takeBack}
      />
    </Bar>
  )
}

const showPlace = () => bringIntoView('[data-asked]')

function Bar({ children }: { children: ReactNode }) {
  return (
    <section
      aria-label={t().questions.label}
      data-ask="tall"
      className="border-divider bg-surface-warm max-h-[45vh] shrink-0 overflow-y-auto border-t"
    >
      <div className="mx-auto flex w-full max-w-(--spacing-guide-prose-max) flex-col gap-2 px-6 py-3 transition duration-(--duration-base) ease-(--ease-out) starting:translate-y-1 starting:opacity-0">
        {children}
      </div>
    </section>
  )
}

function Line({
  text,
  details,
  children,
}: {
  text: string
  details?: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="min-w-0 flex-1 basis-48">
        <p className="text-sm">{text}</p>
        {details && <Facts>{details}</Facts>}
      </div>
      {children}
    </div>
  )
}

function Said({
  at,
  segments,
  nameOf,
  onPlay,
}: {
  at: string | null
  segments: Segment[]
  nameOf: (segment: Segment) => string
  onPlay: ((seconds: number) => void) | undefined
}) {
  const seconds = at ? secondsAt(at) : undefined
  const said =
    seconds === undefined
      ? undefined
      : segments.findLast((s) => Math.floor(s.start) <= seconds)
  if (!said) return null
  const words = (
    <span className="line-clamp-2 min-w-0 text-left text-sm leading-(--lh-prose) font-normal whitespace-normal">
      <span className="text-muted-foreground mr-2">
        {nameOf(said)} {clock(said.start)}
      </span>
      {said.text}
    </span>
  )
  if (!onPlay) return words
  return (
    <Button
      variant="ghost"
      className="-mx-2.5 h-auto items-start justify-start gap-2 py-1"
      title={t().questions.listen}
      onClick={() => onPlay(said.start)}
    >
      <PlayIcon weight="fill" className="mt-1 shrink-0" aria-hidden="true" />
      <span className="sr-only">{t().questions.listen}</span>
      {words}
    </Button>
  )
}

function OwnAnswer({
  question: { was, todo },
  previewOf,
  text,
  isOpened,
  onWrite,
  onAnswer,
  onBack,
}: {
  question: Question
  previewOf: (answer: string) => string | undefined
  text: string
  isOpened: boolean
  onWrite: (text: string) => void
  onAnswer: (answer: string) => void
  onBack: () => void
}) {
  const answer = text.trim()
  const result = answer && previewOf(answer)
  return (
    <form
      className="flex flex-col gap-2"
      onSubmit={(e) => {
        e.preventDefault()
        if (answer) onAnswer(answer)
      }}
      onKeyDown={(e) => {
        if (e.key === 'Escape' && !isComposing(e)) onBack()
      }}
    >
      <label htmlFor="own-answer" className="text-muted-foreground text-sm">
        {todo ? t().questions.rightAnswer : t().questions.instead(was)}
      </label>
      <div className="flex flex-wrap items-center gap-2">
        <Input
          id="own-answer"
          ref={isOpened ? focusField : undefined}
          className="min-w-0 flex-1 basis-48"
          placeholder={todo ? t().questions.examples[todo.part] : undefined}
          value={text}
          onChange={(e) => onWrite(e.target.value)}
        />
        <Button type="submit" disabled={!answer}>
          {t().questions.answer}{' '}
        </Button>
        <Button type="button" variant="ghost" onClick={onBack}>
          {t().questions.back}
        </Button>
      </div>
      {result && (
        <p className="text-sm wrap-anywhere">
          <span className="text-muted-foreground">{t().questions.result}</span>
          {result}
        </p>
      )}
    </form>
  )
}

function Answers({
  question,
  previewOf,
  draft,
  onWrite,
  onAnswer,
  onLater,
  onTakeBack,
}: {
  question: Question
  previewOf: (answer: string) => string | undefined
  draft: string | undefined
  onWrite: (text: string | undefined) => void
  onAnswer: (answer: string) => void
  onLater: () => void
  onTakeBack: (() => void) | undefined
}) {
  const [own, setOwn] = useState<'opened' | 'left'>()
  if (draft !== undefined)
    return (
      <OwnAnswer
        question={question}
        previewOf={previewOf}
        text={draft}
        isOpened={own === 'opened'}
        onWrite={onWrite}
        onAnswer={onAnswer}
        onBack={() => {
          setOwn('left')
          onWrite(undefined)
        }}
      />
    )
  const { was, answers } = question
  const choices = [
    ...new Set(answers.includes(was) ? answers : [was, ...answers]),
  ]
  return (
    <div className="flex flex-wrap items-center gap-2">
      {choices.map((choice) => (
        <Button
          key={choice}
          variant="outline"
          className="h-auto min-h-8 max-w-full shrink py-1 text-left wrap-anywhere whitespace-normal"
          onClick={() => onAnswer(choice)}
        >
          {choice}
          {choice === was && (
            <span className="text-muted-foreground shrink-0 text-xs font-normal">
              {t().questions.keep}
            </span>
          )}
        </Button>
      ))}
      <Button
        variant="ghost"
        ref={own === 'left' ? focusField : undefined}
        onClick={() => {
          setOwn('opened')
          onWrite('')
        }}
      >
        {t().questions.own}
      </Button>
      <span className="ml-auto flex flex-wrap gap-2">
        <TakeBack onClick={onTakeBack} />
        <Button variant="ghost" ref={keepFocus} onClick={onLater}>
          {t().questions.later}{' '}
        </Button>
      </span>
    </div>
  )
}

const focusField = (field: HTMLElement | null) => field?.focus()
