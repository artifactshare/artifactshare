import { DotsThreeIcon } from '@phosphor-icons/react'
import { IconButton } from '~/components/app/icon-button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '~/components/ui/dropdown-menu'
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
}: {
  name: string
  triggerId: string
  actions: BotMenuAction[]
}) {
  const { t } = useT()
  if (actions.length === 0) return null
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
      <DropdownMenuContent align="end">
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
