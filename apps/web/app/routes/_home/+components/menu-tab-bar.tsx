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

const iconClassName =
  'transition-transform duration-(--duration-fast) group-active:scale-90'

const tabClassName =
  'group relative text-muted-foreground focus-visible:ring-ring/50 m-1 flex min-w-0 flex-1 cursor-pointer flex-col items-center justify-center gap-0.5 rounded-[var(--r-md)] border-0 bg-transparent p-0 text-xs font-medium whitespace-nowrap no-underline outline-none active:bg-nav-current focus-visible:ring-3 data-current:text-foreground data-current:font-semibold'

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
  const shownTab = tabBarNav.findIndex(isShown)
  const inMenu = shownTab < 0 && menuItems.some(isShown)
  const selectedColumn = inMenu ? tabBarNav.length : shownTab
  return (
    <nav
      data-bottom-tab-bar
      aria-label={t('lp.nav.menu')}
      className="bg-background border-divider max-nav:flex fixed inset-x-0 bottom-0 z-(--z-topbar) hidden h-[var(--spacing-bottom-tab-bar)] items-stretch justify-around border-t pb-[var(--spacing-1)] [view-transition-name:app-tab-bar]"
    >
      {selectedColumn >= 0 && (
        <span
          data-selected-tab
          aria-hidden="true"
          style={{ transform: `translateX(${selectedColumn * 100}%)` }}
          className="absolute top-0 bottom-(--spacing-1) left-0 w-1/4 p-1 transition-transform duration-(--duration-base) ease-(--ease-out)"
        >
          <span className="bg-nav-current block size-full rounded-[var(--r-md)]" />
        </span>
      )}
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
              className={iconClassName}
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
              className={iconClassName}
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
