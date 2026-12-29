import { useState } from 'react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@artifactshare/ui/dropdown-menu'
import { VisibilityGlyph } from '~/components/app/visibility-chip'
import type { EditableVisibility } from '~/lib/shareable-types'
import { cn } from '@artifactshare/ui/utils'
import { CaretDownIcon } from '@phosphor-icons/react'

const visibilitySelectTriggerClassName = cn(
  'flex w-full cursor-pointer items-center gap-[var(--spacing-2)]',
  'border-input aria-disabled:border-border bg-card rounded-[var(--r-md)] border aria-disabled:cursor-not-allowed aria-disabled:opacity-50',
  'text-foreground px-[var(--spacing-3)] py-[var(--spacing-2)] text-left font-[inherit] text-sm',
  'focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-3 focus-visible:outline-none',
)

const visibilitySelectCopyClassName = 'flex min-w-0 flex-col gap-0'

const visibilitySelectLabelClassName =
  'overflow-hidden text-ellipsis whitespace-nowrap text-sm font-semibold'

const visibilitySelectTriggerDescriptionClassName =
  'text-xs text-muted-foreground'

const visibilitySelectItemDescriptionClassName = 'text-xs text-faint'

const visibilitySelectItemReasonClassName =
  'max-w-72 text-xs text-pretty text-warning'

const visibilitySelectChevronClassName = 'ml-auto shrink-0 size-3.5 text-faint'

const visibilitySelectItemClassName =
  '!gap-[var(--spacing-2)] !px-[var(--spacing-3)] !py-[var(--spacing-2)] aria-disabled:cursor-not-allowed aria-disabled:[&>span>span:first-child]:text-muted-foreground'

interface VisibilitySelectProps {
  selected: EditableVisibility
  availableVisibilities: ReadonlyArray<EditableVisibility>
  label: (visibility: EditableVisibility) => string
  description: (visibility: EditableVisibility) => string
  onSelect: (value: EditableVisibility) => void
  unavailable?: (visibility: EditableVisibility) => string | undefined
  ariaLabel?: string
  disabled?: boolean
}

export function VisibilitySelect({
  selected,
  availableVisibilities,
  label,
  description,
  onSelect,
  unavailable = () => undefined,
  ariaLabel,
  disabled = false,
}: VisibilitySelectProps) {
  const [open, setOpen] = useState(false)
  return (
    <DropdownMenu
      modal={false}
      open={open && !disabled}
      onOpenChange={(next) => {
        if (!next || !disabled) setOpen(next)
      }}
    >
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          className={visibilitySelectTriggerClassName}
          aria-label={ariaLabel}
          aria-disabled={disabled || undefined}
        >
          <VisibilityGlyph visibility={selected} />
          <span className={visibilitySelectCopyClassName}>
            <span className={visibilitySelectLabelClassName}>
              {label(selected)}
            </span>
            <small className={visibilitySelectTriggerDescriptionClassName}>
              {description(selected)}
            </small>
          </span>
          <CaretDownIcon
            className={visibilitySelectChevronClassName}
            aria-hidden="true"
          />
        </button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="start">
        <DropdownMenuRadioGroup
          value={selected}
          onValueChange={(v) => {
            const value = v as EditableVisibility
            if (!disabled && !unavailable(value)) onSelect(value)
          }}
        >
          {availableVisibilities.map((value) => {
            const reason = unavailable(value)
            return (
              <DropdownMenuRadioItem
                key={value}
                value={value}
                className={visibilitySelectItemClassName}
                aria-disabled={reason ? true : undefined}
                onSelect={(event) => {
                  if (reason) event.preventDefault()
                }}
              >
                <VisibilityGlyph visibility={value} />
                <span className={visibilitySelectCopyClassName}>
                  <span className={visibilitySelectLabelClassName}>
                    {label(value)}
                  </span>
                  <small
                    className={
                      reason
                        ? visibilitySelectItemReasonClassName
                        : visibilitySelectItemDescriptionClassName
                    }
                  >
                    {reason ?? description(value)}
                  </small>
                </span>
              </DropdownMenuRadioItem>
            )
          })}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
