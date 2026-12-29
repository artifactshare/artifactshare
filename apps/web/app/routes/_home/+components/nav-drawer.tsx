import { useState, type ReactNode } from 'react'
import { useLocation } from 'react-router'
import { Button } from '@artifactshare/ui/button'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@artifactshare/ui/sheet'
import { useAdjustOnChange } from '~/hooks/use-adjust-on-change'
import { useMediaQuery } from '~/hooks/use-media-query'
import { useT } from '~/hooks/use-t'
import { cn } from '@artifactshare/ui/utils'
import {
  NavMenu,
  NavMenuLink,
  type NavMenuData,
} from '~/components/app/nav-menu'
import { settingsNavItem } from '~/components/app/menu-items'

export function NavDrawer({
  side,
  workspaceName,
  trigger,
  ...menu
}: NavMenuData & {
  side: 'left' | 'bottom'
  workspaceName: string
  trigger: ReactNode
}) {
  const { t } = useT()
  const { key } = useLocation()
  const columnShown = useMediaQuery('(min-width: 1024px)')
  const [open, setOpen] = useState(false)
  const close = () => setOpen(false)
  useAdjustOnChange(`${key} ${columnShown}`, close)
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>{trigger}</SheetTrigger>
      <SheetContent
        side={side}
        aria-describedby={undefined}
        className={cn(
          'tablet:hidden gap-0',
          side === 'bottom' &&
            'max-h-(--height-search-filter-sheet) rounded-t-xl',
        )}
      >
        <SheetHeader>
          <SheetTitle className="min-w-0">
            <span className="truncate">{workspaceName}</span>
          </SheetTitle>
          <SheetClose asChild>
            <Button variant="ghost" className="max-tablet:min-h-11">
              {t('settings.close')}
            </Button>
          </SheetClose>
        </SheetHeader>
        <nav
          aria-label={t('lp.nav.menu')}
          className="flex min-h-0 flex-1 flex-col"
        >
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-2">
            <NavMenu {...menu} onNavigate={close} />
          </div>
          <div className="border-divider border-t p-2">
            <NavMenuLink item={settingsNavItem} onNavigate={close} />
          </div>
        </nav>
      </SheetContent>
    </Sheet>
  )
}
