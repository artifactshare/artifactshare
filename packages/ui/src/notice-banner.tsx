import type { ComponentProps } from 'react'
import {
  CheckIcon,
  WarningIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'

import { Alert } from './alert'
import { cn } from './utils'

export type NoticeKind = 'success' | 'warning' | 'error'

export function NoticeBanner({
  className,
  kind,
  urgent = false,
  announce = true,
  children,
  ...props
}: Omit<ComponentProps<typeof Alert>, 'role'> & {
  kind: NoticeKind
  urgent?: boolean
  announce?: boolean
}) {
  const Icon =
    kind === 'success'
      ? CheckIcon
      : kind === 'warning'
        ? WarningIcon
        : WarningCircleIcon
  return (
    <Alert
      {...props}
      role={
        !announce
          ? undefined
          : kind === 'error' || (kind === 'warning' && urgent)
            ? 'alert'
            : 'status'
      }
      className={cn(
        'text-foreground rounded-[var(--r-md)] px-[var(--spacing-4)] py-[var(--spacing-3)]',
        kind === 'success' &&
          'border-success/30 bg-success-soft [&>svg]:text-success',
        kind === 'warning' &&
          'border-warning/30 bg-warning-soft [&>svg]:text-warning',
        kind === 'error' &&
          'border-destructive/30 bg-destructive/10 [&>svg]:text-destructive',
        className,
      )}
    >
      <Icon size={16} aria-hidden="true" />
      <div className="min-w-0 space-y-2">{children}</div>
    </Alert>
  )
}
