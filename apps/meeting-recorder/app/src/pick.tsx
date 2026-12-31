import { Button } from '@artifactshare/ui/button'
import { Input } from '@artifactshare/ui/input'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@artifactshare/ui/popover'
import { cn } from '@artifactshare/ui/utils'
import { type KeyboardEvent, useRef, useState } from 'react'

import { dayName, isUnknown, needsCheck } from './format'
import { isComposing } from './typing'
import { records } from './i18n/records.ts'
import { t } from './i18n/text.ts'

export type Doubt = 'asked' | 'open'
export type Choice = { label: string; value: string }

export function Pick({
  label,
  value,
  choices,
  withDate,
  doubt,
  isNew,
  disabled,
  onChange,
}: {
  label: string
  value: string
  choices: Choice[]
  withDate?: boolean
  doubt: Doubt | undefined
  isNew: boolean
  disabled: boolean
  onChange: (value: string) => void
}) {
  const { unknown } = records()
  const [draft, setDraft] = useState<string>()
  const panel = useRef<HTMLDivElement>(null)
  const finish = (next?: string) => {
    setDraft(undefined)
    if (next !== undefined && next.trim() !== value)
      onChange(next.trim() || unknown)
  }
  const move = (e: KeyboardEvent) => {
    if (isComposing(e) || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return
    if (e.target instanceof HTMLInputElement && e.target.type === 'date') return
    e.preventDefault()
    const stops = [
      ...(panel.current?.querySelectorAll<HTMLElement>('[data-stop]') ?? []),
    ]
    const at = stops.indexOf(document.activeElement as HTMLElement)
    stops[at + (e.key === 'ArrowDown' ? 1 : -1)]?.focus()
  }
  return (
    <Popover
      open={draft !== undefined}
      onOpenChange={(open) =>
        open ? setDraft(isUnknown(value) ? '' : value) : finish(draft)
      }
    >
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={t().common.list([label, value])}
          disabled={disabled}
          data-new={isNew || undefined}
          data-asked={doubt === 'asked' || undefined}
          className={cn(
            '-ml-2.5 h-auto min-h-7 justify-start py-0.5 text-left text-sm font-normal whitespace-normal',
            isUnknown(value) && 'text-faint',
            isNew && 'bg-link-soft',
            doubt === 'open' && 'bg-search-highlight/50',
            (doubt === 'asked' || needsCheck(value)) && 'bg-search-highlight',
          )}
        >
          {value}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        ref={panel}
        align="start"
        collisionPadding={8}
        className="w-60 p-2"
        aria-label={label}
        onKeyDown={move}
        onEscapeKeyDown={(e) => {
          e.preventDefault()
          if (!e.isComposing) finish()
        }}
      >
        <Input
          data-stop
          aria-label={label}
          value={draft ?? ''}
          placeholder={t().minutes.enter(label)}
          onFocus={(e) => e.target.select()}
          onChange={(e) => setDraft(e.target.value)}
          onKeyDown={(e) => {
            if (e.key !== 'Enter' || isComposing(e)) return
            e.preventDefault()
            finish(draft)
          }}
        />
        <div className="mt-1 flex flex-col">
          {[...choices, { label: unknown, value: unknown }]
            .filter((choice) => choice.value !== value)
            .map((choice) => (
              <Button
                key={choice.label}
                data-stop
                variant="ghost"
                className="justify-between font-normal"
                onClick={() => finish(choice.value)}
              >
                <span>{choice.label}</span>
                {choice.value !== choice.label && (
                  <span className="text-faint text-xs">{choice.value}</span>
                )}
              </Button>
            ))}
          {withDate && (
            <label className="flex h-8 items-center justify-between gap-2 px-2.5 text-sm">
              {t().minutes.pickDate}
              <input
                type="date"
                className="border-input focus-visible:border-ring focus-visible:ring-ring/50 h-7 min-w-0 rounded-[var(--r-sm)] border px-1.5 text-xs outline-none focus-visible:ring-3"
                onChange={(e) =>
                  e.target.valueAsDate &&
                  setDraft(dayName(localDay(e.target.value)))
                }
              />
            </label>
          )}
        </div>
      </PopoverContent>
    </Popover>
  )
}

function localDay(text: string): Date {
  const [year, month, day] = text.split('-').map(Number)
  return new Date(year ?? 0, (month ?? 1) - 1, day)
}
