import type { ReactNode } from 'react'
import { cn } from '~/lib/utils'

export function FormProblem({
  id,
  children,
  className,
}: {
  id: string
  children: ReactNode
  className?: string
}) {
  return (
    <p
      id={id}
      className={cn('text-destructive text-sm text-pretty', className)}
    >
      {children}
    </p>
  )
}
