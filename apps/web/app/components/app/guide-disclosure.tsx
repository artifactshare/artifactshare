import type { ReactNode } from 'react'
import { CaretRightIcon } from '@phosphor-icons/react'
import { cn } from '@artifactshare/ui/utils'
import { useLocationHash } from '~/hooks/use-location-hash'
import { guideFocusRingRoundedClassName } from './guide-styles'

export function GuideDisclosure({
  id,
  summary,
  children,
}: {
  id?: string
  summary: ReactNode
  children: ReactNode
}) {
  const hash = useLocationHash()
  return (
    <details
      id={id}
      open={id !== undefined && hash === `#${id}`}
      className="group border-border scroll-mt-scroll-anchor border-b"
    >
      <summary
        className={cn(
          'hover:bg-muted flex cursor-pointer list-none items-start gap-3 py-3 [&::-webkit-details-marker]:hidden',
          guideFocusRingRoundedClassName,
        )}
      >
        <CaretRightIcon
          aria-hidden="true"
          size={16}
          className="text-muted-foreground mt-1 shrink-0 transition-transform duration-[var(--duration-fast)] group-open:rotate-90 motion-reduce:transition-none"
        />
        <div className="min-w-0 flex-1">{summary}</div>
      </summary>
      <div className="min-w-0 pb-5 pl-7">{children}</div>
    </details>
  )
}
