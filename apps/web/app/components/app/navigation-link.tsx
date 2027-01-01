import type { Icon as PhosphorIcon } from '@phosphor-icons/react'

const settingsDisabledClassName =
  'flex items-center gap-[var(--spacing-2)] min-h-8 px-[var(--spacing-3)] rounded-[var(--r-sm)] text-sm text-muted-foreground no-underline hover:bg-accent hover:text-accent-foreground focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none max-stack:flex-none hover:text-muted-foreground cursor-not-allowed opacity-50 hover:bg-transparent'

export function NavigationLinkDisabled({
  icon: Icon,
  label,
  note,
}: {
  icon: PhosphorIcon
  label: string
  note?: string
}) {
  return (
    <span aria-disabled="true" className={settingsDisabledClassName}>
      <Icon size={16} aria-hidden="true" />
      {label}
      {note ? <span className="text-xs">{note}</span> : null}
    </span>
  )
}
