import { Button } from '@artifactshare/ui/button'
import { IconButton } from '@artifactshare/ui/icon-button'
import { NoticeBanner } from '@artifactshare/ui/notice-banner'
import { Textarea } from '@artifactshare/ui/textarea'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@artifactshare/ui/tooltip'
import { cn } from '@artifactshare/ui/utils'
import {
  CheckCircleIcon,
  CheckIcon,
  CircleNotchIcon,
  CopyIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import {
  type ComponentProps,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from 'react'

import { type Meeting, type Notes, loadNotes, saveNotes } from './api'
import { titleOf } from './format'
import { focusOnce, useLoad, useOnLeave } from './hooks'
import { t } from './i18n/text.ts'

export function Page({
  className,
  title,
  hasArrived = false,
  children,
}: {
  className?: string
  title?: string
  hasArrived?: boolean
  children: ReactNode
}) {
  return (
    <main
      ref={hasArrived ? focusOnce : undefined}
      tabIndex={hasArrived ? -1 : undefined}
      aria-label={title}
      className="relative min-h-0 flex-1 overflow-y-auto outline-none"
    >
      <div
        className={cn(
          'mx-auto w-full max-w-(--spacing-guide-prose-max) px-6 py-8',
          className,
        )}
      >
        {children}
      </div>
    </main>
  )
}

export function Lead({ className, ...props }: ComponentProps<'p'>) {
  return (
    <p
      className={cn(
        'text-muted-foreground max-w-[40em] text-base leading-(--lh-prose) text-pretty',
        className,
      )}
      {...props}
    />
  )
}

export function Facts({ className, ...props }: ComponentProps<'p'>) {
  return (
    <p
      className={cn('text-faint text-xs text-pretty tabular-nums', className)}
      {...props}
    />
  )
}

export function Heading({
  className,
  children,
  ...props
}: ComponentProps<'h2'>) {
  return (
    <h2
      className={cn('text-lg leading-(--lh-snug) font-semibold', className)}
      {...props}
    >
      {children}
    </h2>
  )
}

export function Hint({
  label,
  children,
}: {
  label: string
  children: ReactNode
}) {
  return (
    <Tooltip>
      <TooltipTrigger asChild>{children}</TooltipTrigger>
      <TooltipContent sideOffset={4}>{label}</TooltipContent>
    </Tooltip>
  )
}

export function CopyButton({
  label,
  text,
  variant = 'outline',
  size,
  icon = false,
  isCompact = false,
  disabled,
}: {
  label: string
  text: () => string
  variant?: ComponentProps<typeof Button>['variant']
  size?: ComponentProps<typeof Button>['size']
  icon?: boolean
  isCompact?: boolean
  disabled?: boolean
}) {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle')
  // agent-allow(effect): puts the label back some time after the last copy
  useEffect(() => {
    if (state === 'idle') return
    // agent-allow(timer): the user needs time to read the answer
    const timer = setTimeout(() => setState('idle'), 3000)
    return () => clearTimeout(timer)
  }, [state])
  const copy = () =>
    navigator.clipboard.writeText(text()).then(
      () => setState('copied'),
      () => setState('failed'),
    )
  const answers = {
    idle: label,
    copied: t().common.copied,
    failed: t().common.copyFailed,
  }
  const icons = { idle: CopyIcon, copied: CheckIcon, failed: WarningCircleIcon }
  if (icon) {
    return (
      <>
        <span
          role="status"
          className={
            state === 'failed'
              ? 'text-destructive text-xs whitespace-nowrap'
              : 'sr-only'
          }
        >
          {state !== 'idle' && answers[state]}
        </span>
        <Hint label={answers[state]}>
          <IconButton
            icon={icons[state]}
            size="md"
            aria-label={label}
            onClick={copy}
            disabled={disabled}
          />
        </Hint>
      </>
    )
  }
  return (
    <Button variant={variant} size={size} onClick={copy} disabled={disabled}>
      <span className="grid">
        {(['idle', 'copied', 'failed'] as const).map((name) => {
          const Icon = icons[name]
          return (
            <span
              key={name}
              aria-hidden={name !== state}
              className={cn(
                'col-start-1 row-start-1 flex items-center gap-1.5',
                name !== state && 'invisible',
              )}
            >
              <Icon aria-hidden="true" />
              <span className={isCompact ? 'max-tablet:sr-only' : undefined}>
                {answers[name]}
              </span>
            </span>
          )
        })}
      </span>
      <span className="sr-only" role="status">
        {state !== 'idle' && answers[state]}
      </span>
    </Button>
  )
}

export function Folded({
  title,
  children,
}: {
  title: string
  children: ReactNode
}) {
  return (
    <details className="w-full">
      <summary className="text-muted-foreground hover:text-foreground mb-3 w-fit cursor-pointer rounded-sm text-sm">
        {title}
      </summary>
      {children}
    </details>
  )
}

export function Prompt({
  text,
  isMain = false,
  isWhole = false,
  label = t().write.copyRequest,
}: {
  text: string
  isMain?: boolean
  isWhole?: boolean
  label?: string
}) {
  return (
    <div className="flex w-full flex-col items-start gap-3">
      <CopyButton
        variant={isMain ? 'default' : 'outline'}
        label={label}
        text={() => text}
      />
      <pre
        className={cn(
          'bg-muted w-full overflow-auto rounded-[var(--r-md)] p-4 font-sans text-sm leading-(--lh-prose) wrap-anywhere whitespace-pre-wrap',
          !isWhole && 'max-h-60',
        )}
      >
        {text}
      </pre>
    </div>
  )
}

export function ErrorNote({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  return (
    <NoticeBanner kind="error" className={className}>
      <p>{children}</p>
    </NoticeBanner>
  )
}

export function Done({ children, ...props }: ComponentProps<'p'>) {
  return (
    <p className="text-success flex items-start gap-1.5 text-sm" {...props}>
      <CheckCircleIcon
        weight="fill"
        className="mt-0.5 shrink-0"
        aria-hidden="true"
      />
      <span>{children}</span>
    </p>
  )
}

export function Offer({
  label,
  title,
  live,
  isWaiting = live,
  hasFailed,
  takesFocus,
  children,
  action,
}: {
  label?: string
  title: string
  live?: boolean
  isWaiting?: boolean
  hasFailed?: boolean
  takesFocus?: boolean
  children: ReactNode
  action?: ReactNode
}) {
  return (
    <section
      ref={takesFocus ? focusOnce : undefined}
      tabIndex={takesFocus ? -1 : undefined}
      aria-label={label ?? title}
      className="border-border bg-surface-warm flex flex-wrap items-center gap-x-6 gap-y-3 rounded-[var(--r-md)] border px-4 py-3 outline-none"
    >
      <div className="min-w-0 flex-1 basis-72">
        <h2
          className="flex items-center gap-2 text-sm font-semibold"
          aria-live={live ? 'polite' : undefined}
        >
          {isWaiting && (
            <CircleNotchIcon
              className="text-link shrink-0 motion-safe:animate-spin"
              aria-hidden="true"
            />
          )}
          {hasFailed && (
            <WarningCircleIcon
              className="text-destructive shrink-0"
              aria-hidden="true"
            />
          )}
          {title}
        </h2>
        <div className="text-muted-foreground mt-0.5 text-sm text-pretty">
          {children}
        </div>
      </div>
      {action}
    </section>
  )
}

const SAVE_AFTER_MS = 400

export function useAutosave<T>(save: (value: T) => Promise<void>) {
  const [error, setError] = useState<string>()
  const unsaved = useRef<T>(undefined)
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined)

  const flush = useRef(async () => {
    clearTimeout(timer.current)
    const next = unsaved.current
    if (next === undefined) return
    unsaved.current = undefined
    try {
      await save(next)
      setError(undefined)
    } catch (e) {
      unsaved.current ??= next
      setError(String(e))
    }
  }).current
  useOnLeave(() => void flush())

  const queue = (value: T) => {
    unsaved.current = value
    clearTimeout(timer.current)
    // agent-allow(timer): one save for many keystrokes
    timer.current = setTimeout(flush, SAVE_AFTER_MS)
  }
  return { queue, flush, error }
}

export function useNotes(id: number) {
  const [notes, setNotes] = useState<Notes>()
  const [unread, setUnread] = useState<string>()
  const { queue, flush, error } = useAutosave((next: Notes) =>
    saveNotes(id, next),
  )

  useLoad(
    id,
    () => loadNotes(id),
    setNotes,
    (e) => setUnread(String(e)),
  )

  const reload = async () => setNotes(await loadNotes(id))
  const change = (part: Partial<Notes>) => {
    if (!notes) return
    const next = { ...notes, ...part }
    setNotes(next)
    queue(next)
    if ('uploads' in part || 'minutes_by' in part) void flush()
  }

  return { notes, change, flush, reload, error: error ?? unread }
}

export function TitleField({
  notes,
  meeting,
  onChange,
}: {
  notes: Notes | undefined
  meeting: Meeting
  onChange: (title: string) => void
}) {
  return (
    <h1 className="-mx-2">
      <input
        aria-label={t().meeting.name}
        value={notes?.title ?? meeting.title}
        placeholder={titleOf({ ...meeting, title: '' })}
        disabled={!notes}
        onChange={(e) => onChange(e.target.value)}
        className="hover:bg-accent focus:ring-ring/50 placeholder:text-foreground w-full rounded-[var(--r-sm)] px-2 py-0.5 text-2xl leading-(--lh-snug) font-semibold text-ellipsis outline-none focus:bg-transparent focus:ring-3"
      />
    </h1>
  )
}

export function MemoField({
  id,
  notes,
  onChange,
  error,
}: {
  id?: string
  notes: Notes | undefined
  onChange: (memo: string) => void
  error: string | undefined
}) {
  return (
    <>
      <Textarea
        id={id}
        aria-label={id ? undefined : t().meeting.tabs.memo}
        value={notes?.memo ?? ''}
        placeholder={t().meeting.memoPlaceholder}
        disabled={!notes}
        onChange={(e) => onChange(e.target.value)}
        className="min-h-48 px-3 leading-(--lh-prose) md:text-base"
      />
      {error && <ErrorNote>{t().meeting.memoFailed}</ErrorNote>}
    </>
  )
}
