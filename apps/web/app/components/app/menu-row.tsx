import type { Icon as PhosphorIcon } from '@phosphor-icons/react'
import type { ReactNode } from 'react'
import { Link } from 'react-router'

import { cn } from '~/lib/utils'

const menuRowClassName =
  'text-muted-foreground hover:bg-accent hover:text-foreground aria-[current=page]:bg-nav-current aria-[current=page]:text-foreground focus-visible:ring-ring/50 tablet:min-h-8 pointer-coarse:min-h-11 flex min-h-11 w-full min-w-0 items-center gap-2 rounded-[var(--r-sm)] px-2 text-sm no-underline outline-none focus-visible:ring-3 aria-[current=page]:font-semibold'

export function MenuRow({
  to,
  icon: Icon,
  mark,
  label,
  detail,
  trailing,
  current,
  onClick,
}: {
  to?: string
  icon?: PhosphorIcon
  mark?: ReactNode
  label: string
  detail?: string
  trailing?: ReactNode
  current?: boolean
  onClick?: () => void
}) {
  const className = cn(menuRowClassName, detail && 'py-1')
  const content = (
    <>
      <span className="flex size-5 shrink-0 items-center justify-center">
        {Icon ? (
          <Icon
            size={16}
            weight={current ? 'fill' : undefined}
            aria-hidden="true"
          />
        ) : (
          mark
        )}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate" title={label}>
          {label}
        </span>
        {detail ? (
          <span className="text-muted-foreground block truncate text-xs font-medium">
            {detail}
          </span>
        ) : null}
      </span>
      {trailing}
    </>
  )
  if (to === undefined)
    return (
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={onClick}
        className={cn(
          className,
          'cursor-pointer border-0 bg-transparent text-left',
        )}
      >
        {content}
      </button>
    )
  return (
    <Link
      to={to}
      onClick={onClick}
      aria-current={current ? 'page' : undefined}
      className={className}
    >
      {content}
    </Link>
  )
}
