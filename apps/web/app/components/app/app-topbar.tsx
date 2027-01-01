import type { ComponentProps, ReactNode } from 'react'

import { cn } from '@artifactshare/ui/utils'

export function AppTopbar({
  className,
  children,
  ...props
}: {
  className?: string
  children: ReactNode
} & Pick<ComponentProps<'header'>, 'id' | 'aria-labelledby'>) {
  return (
    <header
      id="app-topbar"
      className={cn(
        'bg-background border-divider sticky top-0 z-[var(--z-topbar)] flex h-12 items-center gap-1.5 border-b px-3',
        'max-nav:gap-1 max-nav:px-2',
        className,
      )}
      {...props}
    >
      {children}
    </header>
  )
}
