import { Button } from '@artifactshare/ui/button'
import { IconButton } from '@artifactshare/ui/icon-button'
import { MicrophoneIcon } from '@phosphor-icons/react'

import type { PlannedEvent } from './api'
import { clockRange } from './format'
import { ErrorNote, Facts, Heading, Hint } from './parts'
import { type Today, isRunning, untilText } from './today'

const nameOf = ({ title }: PlannedEvent) => title || '名前のない予定'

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
      aria-label="次の会議"
      className="border-border bg-surface-warm mt-5 flex flex-wrap items-center gap-x-6 gap-y-3 rounded-[var(--r-lg)] border p-4"
    >
      <div className="min-w-0 flex-1 basis-56">
        <p className="text-muted-foreground text-sm tabular-nums">
          {clockRange(event.start, event.end)}
          {until && `、${until}`}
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
        pendingLabel="準備しています"
        disabled={isDisabled}
      >
        <MicrophoneIcon weight="fill" aria-hidden="true" />
        録音を始める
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
  const isEmpty = !next && others.length === 0
  if (next && others.length === 0 && !hasFailed) return null
  return (
    <section>
      <Heading>{next ? 'ほかの予定' : '今日の予定'}</Heading>
      {hasFailed && (
        <ErrorNote className="mt-2">
          カレンダーを読み込めませんでした。
          {!isEmpty && '前に読んだ予定を出しています。'}自動でやり直します
        </ErrorNote>
      )}
      {isEmpty && !hasFailed && (
        <p className="text-muted-foreground mt-2 text-sm">
          今日の残りの予定はありません
        </p>
      )}
      <ul className="border-divider mt-2 border-t empty:hidden">
        {others.map(({ event, recorded }) => (
          <li
            key={event.id}
            className="border-divider flex min-h-12 flex-wrap items-center gap-x-4 gap-y-2 border-b py-1.5 text-sm"
          >
            <Facts className="w-24 shrink-0">
              {clockRange(event.start, event.end)}
            </Facts>
            <span className="min-w-0 flex-1 wrap-anywhere">
              {nameOf(event)}
              {isRunning(event) && (
                <span className="text-muted-foreground block text-xs">
                  始まっています
                </span>
              )}
            </span>
            {recorded !== undefined ? (
              <Button
                variant="ghost"
                size="sm"
                aria-label={`${nameOf(event)}の録音を開く`}
                onClick={() => onOpen(recorded)}
              >
                録音を開く
              </Button>
            ) : starting === event.id ? (
              <Button variant="ghost" size="sm" pending>
                準備しています
              </Button>
            ) : (
              <Hint label="録音を始める">
                <IconButton
                  icon={MicrophoneIcon}
                  size="md"
                  aria-label={`${nameOf(event)}の録音を始める`}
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

export function StartError({ className }: { className?: string }) {
  return (
    <ErrorNote className={className}>
      録音は始まっていません。マイクがつながっているか、録音が許可されているかを確認して、もう一度お試しください
    </ErrorNote>
  )
}
