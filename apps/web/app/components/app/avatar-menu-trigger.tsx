import type { ReactNode } from 'react'
import { CaretUpDownIcon } from '@phosphor-icons/react'
import { Badge } from '@artifactshare/ui/badge'
import { DropdownMenuTrigger } from '@artifactshare/ui/dropdown-menu'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@artifactshare/ui/tooltip'
import { AuthorAvatar } from './author-avatar'
import { guideFocusRingClassName } from './guide-styles'
import { useT } from '~/hooks/use-t'
import type { UserInfo } from '~/lib/user'
import { cn } from '@artifactshare/ui/utils'

const roundTriggerClassName = cn(
  'relative inline-flex size-6.5 shrink-0 cursor-pointer items-center justify-center rounded-full border-0 p-0 text-xs font-medium text-white shadow-[var(--shadow-inset-hairline)]',
  guideFocusRingClassName,
)

const rowTriggerClassName = cn(
  'text-foreground hover:bg-accent aria-expanded:bg-accent max-tablet:size-11 max-tablet:justify-center tablet:min-h-10 tablet:w-full tablet:px-2 inline-flex min-w-0 cursor-pointer items-center gap-2 rounded-[var(--r-sm)] border-0 bg-transparent p-0 text-left text-sm font-medium pointer-coarse:min-h-11',
  guideFocusRingClassName,
)

function AccountRow({
  avatar,
  name,
  accountLabel,
  accessRequestCount,
}: {
  avatar: ReactNode
  name: string
  accountLabel: string
  accessRequestCount: number
}) {
  return (
    <>
      <span aria-hidden="true" className="relative inline-flex shrink-0">
        {avatar}
      </span>
      <span className="max-tablet:sr-only relative min-w-0 flex-1 truncate">
        {name}
        <span className="sr-only">, {accountLabel}</span>
      </span>
      {accessRequestCount > 0 ? (
        <Badge aria-hidden="true" variant="info" className="max-tablet:hidden">
          {accessRequestCount}
        </Badge>
      ) : null}
      <CaretUpDownIcon
        size={16}
        className="text-muted-foreground max-tablet:hidden shrink-0"
        aria-hidden="true"
      />
    </>
  )
}

export function AvatarMenuTrigger({
  user,
  variant,
  className,
  accessRequestCount,
  showDot,
}: {
  user: UserInfo
  variant: 'default' | 'shell' | 'viewer'
  className?: string
  accessRequestCount: number
  showDot: boolean
}) {
  const { t } = useT()
  const shell = variant === 'shell'
  const accountLabel =
    accessRequestCount > 0
      ? t('accessRequests.pendingAccessible', {
          count: accessRequestCount,
          email: user.email,
        })
      : showDot
        ? t('updates.newAccessible', { email: user.email })
        : user.email
  const avatar = (
    <>
      <AuthorAvatar
        id={user.id}
        image={user.image}
        initial={user.initial}
        size="menu"
        loading="eager"
        className={cn(
          'text-white',
          variant === 'viewer' && 'max-phone:size-7.5',
        )}
      />
      {(showDot || accessRequestCount > 0) && (
        <span
          aria-hidden="true"
          className={cn(
            'border-background bg-link absolute top-0 right-0 size-2.5 rounded-full border-2',
            shell && accessRequestCount > 0 && 'tablet:hidden',
          )}
        />
      )}
    </>
  )
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <DropdownMenuTrigger asChild>
          <button
            type="button"
            data-avatar-menu-trigger
            className={cn(
              shell ? rowTriggerClassName : roundTriggerClassName,
              variant === 'viewer' && 'max-phone:size-7.5',
              className,
            )}
            aria-label={shell ? undefined : accountLabel}
          >
            {shell ? (
              <AccountRow
                avatar={avatar}
                name={user.name || user.email}
                accountLabel={accountLabel}
                accessRequestCount={accessRequestCount}
              />
            ) : (
              avatar
            )}
          </button>
        </DropdownMenuTrigger>
      </TooltipTrigger>
      <TooltipContent sideOffset={variant === 'viewer' ? 24 : 0}>
        {user.email}
      </TooltipContent>
    </Tooltip>
  )
}
