import { GearIcon } from '@phosphor-icons/react'
import { useLocation } from 'react-router'
import { cn } from '@artifactshare/ui/utils'
import { useT } from '~/hooks/use-t'
import type { UserInfo } from '~/lib/user'
import { AppTopbar, TopbarBrand } from '~/components/app/app-topbar'
import { AvatarMenu } from '~/components/app/avatar-menu'
import { SearchPalette } from '~/components/app/search-palette'
import { NavigationLink } from '~/components/app/navigation-link'
import {
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from '@artifactshare/ui/tooltip'
import { ProjectsDropdown } from './projects-dropdown'
import {
  primaryNav,
  topbarNavIconClassName,
  topbarNavItemClassName,
  topbarNavLabelClassName,
} from './primary-nav'
import type { JoinedProjectNav } from '~/components/app/menu-items'

interface TopbarProps {
  searchResults?: boolean
  workspaceName: string
  user: UserInfo
  joinedProjects?: JoinedProjectNav[]
  searchProject?: { id: string; name: string }
  skills?: boolean
}

export function Topbar({
  workspaceName,
  user,
  joinedProjects,
  searchProject,
  searchResults = false,
  skills = false,
}: TopbarProps) {
  const { t } = useT()
  const location = useLocation()
  const results = searchResults || /\/search$/.test(location.pathname)
  const settingsLabel = t('team.settings')

  return (
    <AppTopbar>
      <div
        className={
          results
            ? 'max-nav:hidden flex min-w-0 items-center gap-1.5'
            : 'contents'
        }
      >
        <TopbarBrand workspaceName={workspaceName} title={t('tb.home')} />
      </div>
      <nav
        className={cn(
          'max-nav:gap-0 inline-flex shrink-0 items-center gap-1',
          results && 'max-nav:hidden',
        )}
        aria-label={t('tb.homeView')}
      >
        {primaryNav(skills).map(([to, key, icon]) =>
          to === '/projects' && joinedProjects?.length ? (
            <ProjectsDropdown key={to} joinedProjects={joinedProjects} />
          ) : (
            <Tooltip key={to}>
              <TooltipTrigger asChild>
                <NavigationLink
                  variant="topbar"
                  to={to}
                  end={to === '/'}
                  icon={icon}
                  label={t(key)}
                  aria-label={t(key)}
                  className={cn('max-nav:hidden', topbarNavItemClassName)}
                  iconClassName={topbarNavIconClassName}
                  labelClassName={topbarNavLabelClassName}
                />
              </TooltipTrigger>
              <TooltipContent className="wide:hidden">{t(key)}</TooltipContent>
            </Tooltip>
          ),
        )}
      </nav>
      <SearchPalette project={searchProject} results={results} />
      <div
        className={cn(
          'max-nav:gap-1 nav:ml-auto flex shrink-0 items-center gap-1.5',
          results && 'max-nav:hidden',
        )}
      >
        <Tooltip>
          <TooltipTrigger asChild>
            <NavigationLink
              variant="topbar"
              to="/settings/tokens"
              icon={GearIcon}
              label={settingsLabel}
              aria-label={settingsLabel}
              labelClassName="max-topbar:hidden"
            />
          </TooltipTrigger>
          <TooltipContent className="topbar:hidden">
            {settingsLabel}
          </TooltipContent>
        </Tooltip>
        <AvatarMenu user={user} />
      </div>
    </AppTopbar>
  )
}
