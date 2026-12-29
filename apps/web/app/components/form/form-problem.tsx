import type { ReactNode, Ref } from 'react'
import { cn } from '@artifactshare/ui/utils'

export function FormProblem({
  id,
  children,
  className,
  ref,
}: {
  id: string
  children: ReactNode
  className?: string
  ref?: Ref<HTMLParagraphElement>
}) {
  return (
    <p
      ref={ref}
      id={id}
      className={cn(
        'text-destructive scroll-mb-4 text-sm text-pretty',
        className,
      )}
    >
      {children}
    </p>
  )
}
