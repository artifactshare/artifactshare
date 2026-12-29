import type { ComponentProps } from 'react'
import { Button } from '@artifactshare/ui/button'
import { cn } from '@artifactshare/ui/utils'

export function SubmitButton({
  label,
  pendingLabel,
  pending,
  announcement = null,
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
        pending={pending}
        pendingLabel={pendingLabel}
        {...props}
      >
        {label}
        {children}
      </Button>
      <p role="status" className="sr-only">
        {pending ? pendingLabel : announcement}
      </p>
    </>
  )
}

function PendingLabel({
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
