import { ListIcon } from '@phosphor-icons/react'
import { Link, useLocation } from 'react-router'
import { AppTopbar } from '~/components/app/app-topbar'
import { BrandMark } from '@artifactshare/ui/brand-mark'
import { AvatarMenu } from '~/components/app/avatar-menu'
import { SearchPalette } from '~/components/app/search-palette'
import { Button } from '@artifactshare/ui/button'
import { useT } from '~/hooks/use-t'
import type { UserInfo } from '~/lib/user'
import { cn } from '@artifactshare/ui/utils'
import { NavDrawer } from './nav-drawer'
import {
  NavMenu,
  NavMenuLink,
  type NavMenuData,
} from '~/components/app/nav-menu'
import { settingsNavItem } from '~/components/app/menu-items'

interface AppHeaderProps extends NavMenuData {
  workspaceName: string
  user: UserInfo
  searchProject?: { id: string; name: string }
  searchResults?: boolean
}

function MenuBrand({
  workspaceName,
  title,
}: {
  workspaceName: string
  title: string
}) {
  return (
    <Link
      to="/"
      className="text-muted-foreground hover:bg-accent hover:text-foreground focus-visible:ring-ring/50 max-nav:min-h-11 max-nav:min-w-11 max-nav:justify-center tablet:flex-1 flex min-w-0 items-center gap-2 rounded-[var(--r-sm)] px-1.5 py-1 text-sm no-underline outline-none focus-visible:ring-3"
      title={title}
    >
      <BrandMark size={20} className="shrink-0" aria-hidden="true" />
      <span className="max-nav:sr-only min-w-0 leading-[var(--lh-snug)]">
        <span className="text-foreground max-tablet:sr-only block font-semibold">
          Artifact Share
        </span>
        <span className="max-tablet:text-foreground max-tablet:text-sm max-tablet:font-medium block truncate text-xs">
          {workspaceName}
        </span>
      </span>
    </Link>
  )
}

export function AppHeader({
  workspaceName,
  user,
  joinedProjects,
  skills,
  meetings,
  searchProject,
  searchResults = false,
}: AppHeaderProps) {
  const { t } = useT()
  const { pathname } = useLocation()
  const results = searchResults || /\/search$/.test(pathname)
  const besideSearch = results && 'max-nav:hidden'
  const menu = { joinedProjects, skills, meetings }

  return (
    <AppTopbar className="tablet:h-(--height-app-nav) tablet:w-app-nav tablet:shrink-0 tablet:flex-col tablet:items-stretch tablet:gap-3 tablet:self-start tablet:border-r tablet:border-b-0 tablet:bg-surface-warm tablet:p-2 max-tablet:[view-transition-name:app-topbar]">
      <NavDrawer
        side="left"
        workspaceName={workspaceName}
        {...menu}
        trigger={
          <Button
            variant="ghost"
            className="max-nav:hidden tablet:hidden min-h-11"
          >
            <ListIcon aria-hidden="true" />
            {t('lp.nav.menu')}
          </Button>
        }
      />
      <div className={cn('max-nav:shrink-0 flex min-w-0', besideSearch)}>
        <MenuBrand workspaceName={workspaceName} title={t('tb.home')} />
      </div>
      <SearchPalette project={searchProject} results={results} />
      <nav
        aria-label={t('lp.nav.menu')}
        className="max-tablet:hidden flex min-h-0 flex-1 flex-col"
      >
        <div className="-mx-2 min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-1">
          <NavMenu {...menu} />
        </div>
        <div className="border-divider border-t pt-2">
          <NavMenuLink item={settingsNavItem} />
        </div>
      </nav>
      <div
        className={cn(
          'max-tablet:ml-auto tablet:-mt-2 flex shrink-0',
          besideSearch,
        )}
      >
        <AvatarMenu user={user} variant="shell" accessRequestsTopbar="shell" />
      </div>
    </AppTopbar>
  )
}
