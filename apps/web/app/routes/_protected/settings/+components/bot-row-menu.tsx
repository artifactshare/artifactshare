import { DotsThreeIcon } from '@phosphor-icons/react'
import { IconButton } from '@artifactshare/ui/icon-button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@artifactshare/ui/dropdown-menu'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'

export type BotMenuAction = {
  key: string
  label: TKey
  destructive?: boolean
  onSelect: () => void
}

export function BotRowMenu({
  name,
  triggerId,
  actions,
  note,
}: {
  name: string
  triggerId: string
  actions: BotMenuAction[]
  note?: string
}) {
  const { t } = useT()
  if (actions.length === 0 && !note) return null
  const routine = actions.filter((action) => !action.destructive)
  const destructive = actions.filter((action) => action.destructive)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <IconButton
          type="button"
          id={triggerId}
          icon={DotsThreeIcon}
          size="md"
          aria-label={t('team.bots.menu', { name })}
        />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-auto max-w-72">
        {note ? (
          <p
            data-testid="bot-menu-note"
            className="text-muted-foreground px-[var(--spacing-2)] py-[var(--spacing-1_5)] text-xs text-pretty"
          >
            {note}
          </p>
        ) : null}
        {note && actions.length > 0 ? <DropdownMenuSeparator /> : null}
        {routine.map((action) => (
          <DropdownMenuItem key={action.key} onSelect={action.onSelect}>
            {t(action.label)}
          </DropdownMenuItem>
        ))}
        {routine.length > 0 && destructive.length > 0 ? (
          <DropdownMenuSeparator />
        ) : null}
        {destructive.map((action) => (
          <DropdownMenuItem
            key={action.key}
            variant="destructive"
            onSelect={action.onSelect}
          >
            {t(action.label)}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
