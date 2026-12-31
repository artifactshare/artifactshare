import { Button } from '@artifactshare/ui/button'
import { IconButton } from '@artifactshare/ui/icon-button'
import { MicrophoneIcon } from '@phosphor-icons/react'

import type { PlannedEvent } from './api'
import { clockRange } from './format'
import { StartError } from './mic-error'
import { ErrorNote, Facts, Heading, Hint } from './parts'
import { type Today, isRunning, untilText } from './today'
import { t } from './i18n/text.ts'

const nameOf = ({ title }: PlannedEvent) => title || t().plans.untitled

export function NextMeeting({
  event,
  isStarting,
  isDisabled,
  onStart,
}: {
  event: PlannedEvent
  isStarting: boolean
  isDisabled: boolean
  onStart: () => void
}) {
  const until = untilText(event)
  return (
    <section
      aria-label={t().plans.next}
      className="border-border bg-surface-warm mt-5 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-[var(--r-lg)] border p-4"
    >
      <div className="min-w-0 flex-1 basis-56">
        <p className="text-muted-foreground text-sm tabular-nums">
          {t().common.list([
            clockRange(event.start, event.end),
            ...(until ? [until] : []),
          ])}
        </p>
        <h2 className="mt-0.5 text-lg leading-(--lh-snug) font-semibold wrap-anywhere">
          {nameOf(event)}
        </h2>
      </div>
      <Button
        size="lg"
        className="px-4"
        onClick={onStart}
        pending={isStarting}
        pendingLabel={t().common.preparing}
        disabled={isDisabled}
      >
        <MicrophoneIcon weight="fill" aria-hidden="true" />
        {t().record.start}{' '}
      </Button>
    </section>
  )
}

export function LaterToday({
  today: { next, others },
  hasFailed,
  starting,
  failed,
  onStart,
  onOpen,
}: {
  today: Today
  hasFailed: boolean
  starting: string | undefined
  failed: string | undefined
  onStart: (event: PlannedEvent) => void
  onOpen: (id: number) => void
}) {
  const text = t().plans
  const isEmpty = !next && others.length === 0
  if (next && others.length === 0 && !hasFailed) return null
  return (
    <section>
      <Heading>{next ? text.others : text.today}</Heading>
      {hasFailed && (
        <ErrorNote className="mt-2">{text.failed(!isEmpty)}</ErrorNote>
      )}
      {isEmpty && !hasFailed && (
        <p className="text-muted-foreground mt-2 text-sm">{text.empty}</p>
      )}
      <ul className="border-divider mt-2 border-t empty:hidden">
        {others.map(({ event, recorded }) => (
          <li
            key={event.id}
            className="border-divider flex min-h-12 flex-wrap items-center gap-x-4 gap-y-2 border-b py-1.5 text-sm"
          >
            <Facts className="w-32 shrink-0">
              {clockRange(event.start, event.end)}
            </Facts>
            <span className="min-w-0 flex-1 wrap-anywhere">
              {nameOf(event)}
              {isRunning(event) && (
                <span className="text-muted-foreground block text-xs">
                  {text.running}
                </span>
              )}
            </span>
            {recorded !== undefined ? (
              <Button
                variant="ghost"
                size="sm"
                aria-label={text.openNamed(nameOf(event))}
                onClick={() => onOpen(recorded)}
              >
                {text.open}
              </Button>
            ) : starting === event.id ? (
              <Button variant="ghost" size="sm" pending>
                {' '}
                {t().common.preparing}
              </Button>
            ) : (
              <Hint label={t().record.start}>
                <IconButton
                  icon={MicrophoneIcon}
                  size="md"
                  aria-label={text.recordNamed(nameOf(event))}
                  disabled={starting !== undefined}
                  onClick={() => onStart(event)}
                />
              </Hint>
            )}
            {failed === event.id && <StartError className="basis-full" />}
          </li>
        ))}
      </ul>
    </section>
  )
}
