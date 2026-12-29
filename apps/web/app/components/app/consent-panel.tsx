import type { ComponentProps, ReactNode } from 'react'
import { Alert, AlertDescription } from '@artifactshare/ui/alert'
import { cn } from '@artifactshare/ui/utils'

export function ConsentDetailList({ children }: { children: ReactNode }) {
  return (
    <dl className="mt-2 mb-1 grid w-full max-w-90 grid-cols-1 gap-1.5 text-left">
      {children}
    </dl>
  )
}

export function ConsentDetailTerm({ children }: { children: ReactNode }) {
  return <dt className="text-muted-foreground text-xs">{children}</dt>
}

export function ConsentDetailValue({ children }: { children: ReactNode }) {
  return <dd className="text-foreground wrap-break-word">{children}</dd>
}

export function ConsentScopeList({ children }: { children: ReactNode }) {
  return <ul className="m-0 grid list-disc gap-0.5 pl-4.5">{children}</ul>
}

export function ConsentStatusText({
  className,
  ...props
}: Pick<ComponentProps<'p'>, 'ref' | 'tabIndex' | 'className' | 'children'>) {
  return (
    <p
      role="status"
      className={cn(
        'text-muted-foreground mt-2 mb-1 w-full max-w-90 text-left text-sm',
        className,
      )}
      {...props}
    />
  )
}

export function ConsentErrorAlert({
  id,
  className,
  children,
}: {
  id?: string
  className?: string
  children: ReactNode
}) {
  return (
    <Alert
      variant="destructive"
      id={id}
      className={cn('mt-2 mb-1 w-full max-w-90 text-left', className)}
    >
      <AlertDescription>{children}</AlertDescription>
    </Alert>
  )
}

export function ConsentActions({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  return (
    <div
      className={cn(
        'mt-4 flex items-center gap-2.5 max-sm:[&>button]:min-h-11',
        className,
      )}
    >
      {children}
    </div>
  )
}
