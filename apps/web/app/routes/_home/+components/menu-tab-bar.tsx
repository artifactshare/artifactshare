import { ListIcon } from '@phosphor-icons/react'
import { Link, useLocation, useNavigation } from 'react-router'
import { useT } from '~/hooks/use-t'
import { NavDrawer } from './nav-drawer'
import type { NavMenuData } from '~/components/app/nav-menu'
import {
  isNavItemCurrent,
  primaryNav,
  settingsNavItem,
  tabBarNav,
  type NavItem,
} from '~/components/app/menu-items'

const tabClassName =
  'text-muted-foreground focus-visible:ring-ring/50 m-1 flex min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-[var(--r-md)] border-0 bg-transparent p-0 text-xs font-medium whitespace-nowrap no-underline outline-none active:bg-nav-current focus-visible:ring-3 data-current:text-foreground data-current:bg-nav-current data-current:font-semibold'

export function MenuTabBar({
  workspaceName,
  ...menu
}: NavMenuData & { workspaceName: string }) {
  const { t } = useT()
  const { pathname } = useLocation()
  const opening = useNavigation().location?.pathname
  const menuItems = [...primaryNav(menu), settingsNavItem]
  const opensNavItem =
    opening !== undefined &&
    [...tabBarNav, ...menuItems].some((item) => isNavItemCurrent(item, opening))
  const shown = opensNavItem ? opening : pathname
  const isShown = (item: NavItem) => isNavItemCurrent(item, shown)
  const inMenu = !tabBarNav.some(isShown) && menuItems.some(isShown)
  return (
    <nav
      data-bottom-tab-bar
      aria-label={t('lp.nav.menu')}
      className="bg-background border-divider max-nav:flex fixed inset-x-0 bottom-0 z-(--z-topbar) hidden h-[var(--spacing-bottom-tab-bar)] items-stretch justify-around border-t pb-[var(--spacing-1)] [view-transition-name:app-tab-bar]"
    >
      {tabBarNav.map((item) => {
        const selected = isShown(item)
        return (
          <Link
            key={item.to}
            to={item.to}
            aria-current={isNavItemCurrent(item, pathname) ? 'page' : undefined}
            data-current={selected || undefined}
            className={tabClassName}
          >
            <item.icon
              size={18}
              weight={selected ? 'fill' : undefined}
              aria-hidden="true"
            />
            <span className="max-w-full truncate">{t(item.label)}</span>
          </Link>
        )
      })}
      <NavDrawer
        side="bottom"
        workspaceName={workspaceName}
        {...menu}
        trigger={
          <button
            type="button"
            data-current={inMenu || undefined}
            className={tabClassName}
          >
            <ListIcon
              size={18}
              weight={inMenu ? 'fill' : undefined}
              aria-hidden="true"
            />
            <span>{t('lp.nav.menu')}</span>
          </button>
        }
      />
    </nav>
  )
}
