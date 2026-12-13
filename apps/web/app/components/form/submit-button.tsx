import type { ComponentProps } from 'react'
import { Button } from '~/components/ui/button'
import { cn } from '~/lib/utils'
import { lockedClassName } from '~/lib/locked-class-name'

export function SubmitButton({
  label,
  pendingLabel,
  pending,
  announcement = null,
  className,
  children,
  ...props
}: Omit<ComponentProps<typeof Button>, 'type'> & {
  label: string
  pendingLabel: string
  pending: boolean
  announcement?: string | null
}) {
  return (
    <>
      <Button
        type="submit"
        aria-disabled={pending || undefined}
        className={cn(lockedClassName, className)}
        {...props}
      >
        <PendingLabel
          label={label}
          pendingLabel={pendingLabel}
          pending={pending}
        />
        {children}
      </Button>
      <p role="status" className="sr-only">
        {pending ? pendingLabel : announcement}
      </p>
    </>
  )
}

export function PendingLabel({
  label,
  pendingLabel,
  pending,
}: {
  label: string
  pendingLabel: string
  pending: boolean
}) {
  return (
    <span className="grid">
      <span className={cn('col-start-1 row-start-1', pending && 'invisible')}>
        {label}
      </span>
      <span className={cn('col-start-1 row-start-1', !pending && 'invisible')}>
        {pendingLabel}
      </span>
    </span>
  )
}
