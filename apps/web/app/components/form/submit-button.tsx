import type { ComponentProps } from 'react'
import { Button } from '~/components/ui/button'
import { cn } from '~/lib/utils'

export function SubmitButton({
  label,
  pendingLabel,
  pending,
  className,
  ...props
}: Omit<ComponentProps<typeof Button>, 'type' | 'children'> & {
  label: string
  pendingLabel: string
  pending: boolean
}) {
  return (
    <>
      <Button
        type="submit"
        aria-disabled={pending || undefined}
        className={cn(
          'aria-disabled:pointer-events-none aria-disabled:opacity-50',
          className,
        )}
        {...props}
      >
        <span className="grid">
          <span
            className={cn('col-start-1 row-start-1', pending && 'invisible')}
          >
            {label}
          </span>
          <span
            className={cn('col-start-1 row-start-1', !pending && 'invisible')}
          >
            {pendingLabel}
          </span>
        </span>
      </Button>
      <p role="status" className="sr-only">
        {pending ? pendingLabel : null}
      </p>
    </>
  )
}
