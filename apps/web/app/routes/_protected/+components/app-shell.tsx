import type { ReactNode } from 'react'
import { useMatches } from 'react-router'
import { cn } from '@artifactshare/ui/utils'
import type { UserInfo } from '~/lib/user'
import { useT } from '~/hooks/use-t'
import { focusReturnTargetClassName } from '~/components/app/page-shell-styles'
import {
  AppHeader,
  type AppHeaderProps,
} from '~/routes/_home/+components/app-header'
import { MenuTabBar } from '~/routes/_home/+components/menu-tab-bar'
import { Topbar } from '~/routes/_home/+components/topbar'
import { BottomTabBar } from '~/routes/_home/+components/bottom-tab-bar'
import type { JoinedProjectNav } from '~/components/app/menu-items'

export const APP_SHELL_ROUTE_ID = 'routes/_protected/_shell'

const APP_CONTENT_ID = 'app-content'

export type AppShellData = {
  workspaceName: string
  user: UserInfo
  joinedProjects: JoinedProjectNav[]
  skills?: boolean
  meetings?: boolean
  leftNav?: boolean
}

export type AppShellHandle = {
  searchProject?: (loaderData: unknown) => { id: string; name: string } | null
}

function useSearchProject() {
  const matches = useMatches()
  for (const match of [...matches].reverse()) {
    const handle = match.handle as AppShellHandle | undefined
    if (handle?.searchProject && match.loaderData) {
      return handle.searchProject(match.loaderData) ?? undefined
    }
  }
  return undefined
}

export function AppShell({
  data,
  children,
}: {
  data: AppShellData
  children: ReactNode
}) {
  const searchProject = useSearchProject()
  const { leftNav, meetings, joinedProjects, ...rest } = data
  const shell = {
    ...rest,
    workspaceName: data.workspaceName || '—',
    joinedProjects,
    searchProject,
  }
  return leftNav ? (
    <LeftNavShell {...shell} meetings={meetings}>
      {children}
    </LeftNavShell>
  ) : (
    <>
      <Topbar {...shell} />
      {children}
      <BottomTabBar skills={data.skills} />
    </>
  )
}

function LeftNavShell({
  children,
  ...header
}: AppHeaderProps & { children: ReactNode }) {
  const { t } = useT()
  return (
    <>
      <a
        href={`#${APP_CONTENT_ID}`}
        className="bg-background text-foreground focus-visible:outline-ring sr-only rounded-[var(--r-sm)] text-sm font-semibold focus:not-sr-only focus:fixed focus:top-2 focus:left-2 focus:z-(--z-topbar-raised) focus:px-3 focus:py-2 focus-visible:outline-2"
      >
        {t('lp.nav.skip')}
      </a>
      <div data-left-nav className="tablet:flex">
        <AppHeader {...header} />
        <div
          id={APP_CONTENT_ID}
          tabIndex={-1}
          className={cn(
            '@container/content min-w-0 flex-1',
            focusReturnTargetClassName,
          )}
        >
          {children}
        </div>
      </div>
      <MenuTabBar
        joinedProjects={header.joinedProjects}
        skills={header.skills}
        meetings={header.meetings}
        workspaceName={header.workspaceName}
      />
    </>
  )
}
