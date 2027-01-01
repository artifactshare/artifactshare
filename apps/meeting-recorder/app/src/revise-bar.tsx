import { Button } from '@artifactshare/ui/button'
import { IconButton } from '@artifactshare/ui/icon-button'
import { ArrowUpIcon, CircleNotchIcon, XIcon } from '@phosphor-icons/react'
import { type ReactNode, useRef } from 'react'

import type { Assistant } from './api'
import { useStaysTrue } from './hooks'
import { bringIntoView, keepFocus } from './keep-focus'
import type { Source, useMinutes } from './minutes'
import { OtherWays } from './other-ways'
import { ErrorNote, Facts } from './parts'
import {
  changedIn,
  noteTalk,
  removedIn,
  restorable,
  restored,
  talkOf,
  useTalks,
} from './revisions'
import { isComposing } from './typing'
import { NAMES, useAssistants } from './use-assistants'
import { t } from './i18n/text.ts'

const LATE_MS = 60_000

export function useRevision(
  id: number,
  minutes: ReturnType<typeof useMinutes>,
  source: (() => Source) | undefined,
) {
  useTalks()
  const talk = talkOf(id)
  const wantsField = useRef(false)
  const now = minutes.view?.minutes
  const { change } = talk
  const canUndo = !!change && !!now && restorable(now, change).length > 0
  return {
    ...talk,
    marks: change && talk.say !== undefined ? changedIn(change) : [],
    isReady: source !== undefined,
    write: (draft: string) => noteTalk(id, { draft }),
    ask: async (assistant: Assistant) => {
      const { draft, asked, say } = talkOf(id)
      const words = draft.trim()
      if (!source || !words) return
      wantsField.current = true
      noteTalk(id, { asked: words, say: undefined, hasFailed: false })
      const { transcript } = source()
      const last =
        asked !== undefined && say !== undefined
          ? { words: asked, say }
          : undefined
      const answer = await minutes.revise({
        assistant,
        transcript,
        words,
        last,
      })
      if (answer.state === 'stopped') return
      if (answer.state === 'failed') {
        noteTalk(id, { hasFailed: true, isUnseen: true })
        return
      }
      noteTalk(id, {
        draft: '',
        say: answer.say,
        isUnseen: true,
        ...(answer.change && { change: answer.change }),
        isOwnChange: answer.change !== undefined,
      })
    },
    turnTo: (assistant: Assistant) => noteTalk(id, { assistant }),
    undo: canUndo
      ? () => {
          minutes.change((m) => restored(m, change))
          noteTalk(id, { say: undefined, change: undefined })
        }
      : undefined,
    close: () => noteTalk(id, { say: undefined, hasFailed: false }),
    want: () => {
      wantsField.current = true
    },
    // agent-allow(comment): the field goes away while the assistant works, and comes back for the next words
    field: (field: HTMLElement | null) => {
      if (
        field &&
        wantsField.current &&
        document.activeElement?.matches('body, main')
      ) {
        wantsField.current = false
        field.focus({ preventScroll: true })
      }
      return keepFocus()
    },
    // agent-allow(comment): only what is on the screen counts as seen
    seen: (note: HTMLElement | null) => {
      if (!note || !talkOf(id).isUnseen) return
      noteTalk(id, { isUnseen: false })
      bringIntoView('[data-new]')
    },
  }
}

type Revision = ReturnType<typeof useRevision>

export function ReviseBar({
  revision,
  minutes,
}: {
  revision: Revision
  minutes: ReturnType<typeof useMinutes>
}) {
  const assistants = useAssistants()
  const work = minutes.view?.work
  if (work?.state === 'revising')
    return (
      <Bar>
        <Working
          assistant={work.assistant}
          asked={revision.asked}
          onStop={minutes.stop}
        />
      </Bar>
    )
  const assistant =
    assistants?.find((name) => name === revision.assistant) ?? assistants?.[0]
  if (!assistants || !assistant || minutes.isLocked) return null
  const others = assistants.filter((name) => name !== assistant)
  return (
    <Bar isTall={revision.hasFailed || revision.say !== undefined}>
      {revision.hasFailed && (
        <Failure revision={revision} assistant={assistant} others={others} />
      )}
      {revision.say !== undefined && <Reply revision={revision} />}
      <Words revision={revision} assistant={assistant} />
    </Bar>
  )
}

function Working({
  assistant,
  asked,
  onStop,
}: {
  assistant: Assistant
  asked: string | undefined
  onStop: () => void
}) {
  const isLate = useStaysTrue(true, LATE_MS)
  return (
    <>
      <Asked words={asked} />
      <div className="flex items-center gap-3">
        <CircleNotchIcon
          className="text-link shrink-0 motion-safe:animate-spin"
          aria-hidden="true"
        />
        <div role="status" className="min-w-0 flex-1 text-sm">
          {t().revise.writing(NAMES[assistant])}
          <Facts>{isLate ? t().revise.late : t().revise.hint}</Facts>
        </div>
        <Button variant="ghost" ref={keepFocus} onClick={onStop}>
          {t().common.stop}
        </Button>
      </div>
    </>
  )
}

const Asked = ({ words }: { words: string | undefined }) =>
  words && <Facts className="truncate">{t().revise.asked(words)}</Facts>

function Failure({
  revision: { seen, ask, turnTo, isReady },
  assistant,
  others,
}: {
  revision: Revision
  assistant: Assistant
  others: Assistant[]
}) {
  const name = NAMES[assistant]
  return (
    <div ref={seen} className="flex flex-col items-start gap-2">
      <ErrorNote>{t().revise.failed(name)}</ErrorNote>
      <OtherWays
        label={t().revise.sendElsewhere}
        variant="outline"
        ref={keepFocus}
        disabled={!isReady}
        ways={others.map((other) => ({
          label: t().revise.sendTo(NAMES[other]),
          run: () => {
            turnTo(other)
            void ask(other)
          },
        }))}
      />
    </div>
  )
}

function Reply({ revision }: { revision: Revision }) {
  const { asked, say, change, marks, isOwnChange, undo, seen, close } = revision
  const at = useRef(0)
  const removed = change && isOwnChange ? removedIn(change) : []
  const showNext = () => {
    const places = document.querySelectorAll('[data-new]')
    at.current = (at.current + 1) % Math.max(places.length, 1)
    bringIntoView('[data-new]', at.current)
  }
  return (
    <div
      ref={seen}
      className="flex flex-col gap-1 transition duration-(--duration-base) ease-(--ease-out) starting:translate-y-1 starting:opacity-0"
    >
      <div className="flex items-center gap-2">
        <div className="min-w-0 flex-1">
          <Asked words={asked} />
        </div>
        <IconButton
          icon={XIcon}
          size="md"
          aria-label={t().revise.closeReply}
          ref={keepFocus}
          onClick={close}
        />
      </div>
      <div
        role="status"
        className="max-h-[25vh] overflow-y-auto text-sm leading-(--lh-prose) wrap-anywhere whitespace-pre-wrap"
      >
        {say}
        {!isOwnChange && <Facts>{t().revise.unchanged}</Facts>}
        {removed.length > 0 && <Facts>{t().revise.removed(removed)}</Facts>}
      </div>
      <div className="-ml-2.5 flex flex-wrap gap-2 empty:hidden">
        {undo && (
          <Button variant="ghost" ref={keepFocus} onClick={undo}>
            {isOwnChange ? t().common.undo : t().revise.undoLast}
          </Button>
        )}
        {isOwnChange && marks.length > 1 && (
          <Button variant="ghost" onClick={showNext}>
            {t().revise.showChanges}
          </Button>
        )}
      </div>
    </div>
  )
}

function Words({
  revision: { field, draft, write, isReady, ask },
  assistant,
}: {
  revision: Revision
  assistant: Assistant
}) {
  const name = NAMES[assistant]
  const isEmpty = draft.trim() === ''
  return (
    <form
      className="flex flex-col gap-1"
      onSubmit={(e) => {
        e.preventDefault()
        void ask(assistant)
      }}
    >
      <div className="border-input bg-background focus-within:border-ring focus-within:ring-ring/50 flex items-end gap-1 rounded-[var(--r-lg)] border p-1 transition focus-within:ring-3">
        <textarea
          ref={field}
          rows={1}
          aria-label={t().revise.field}
          aria-describedby="words-hint"
          placeholder={t().revise.placeholder}
          value={draft}
          disabled={!isReady}
          onChange={(e) => write(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || e.shiftKey || isComposing(e)) return
            e.preventDefault()
            void ask(assistant)
          }}
          className="placeholder:text-faint field-sizing-content max-h-30 min-w-0 flex-1 resize-none bg-transparent px-2 py-1 text-sm leading-(--lh-prose) outline-none"
        />
        <IconButton
          type="submit"
          icon={ArrowUpIcon}
          size="md"
          aria-label={t().revise.send}
          active={!isEmpty}
          disabled={!isReady || isEmpty}
        />
      </div>
      <Facts id="words-hint">
        {t().revise.sends(name)}
        <span className="max-tablet:hidden">{t().revise.examples}</span>
      </Facts>
    </form>
  )
}

function Bar({
  isTall = false,
  children,
}: {
  isTall?: boolean
  children: ReactNode
}) {
  return (
    <section
      aria-label={t().revise.label}
      data-ask={isTall ? 'tall' : 'low'}
      className="border-divider bg-surface-warm max-h-[50vh] shrink-0 overflow-y-auto border-t"
    >
      <div className="mx-auto flex w-full max-w-(--spacing-guide-prose-max) flex-col gap-2 px-6 py-3">
        {children}
      </div>
    </section>
  )
}
