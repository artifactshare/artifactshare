import { useLocation, useNavigation } from 'react-router'
import { AppPageHeaderTitle } from '~/components/app/app-page-header'
import { HomeListBreadcrumb } from '~/components/app/home-list-breadcrumb'
import { tabBarNav } from '~/components/app/menu-items'
import { listMainClassName } from '~/components/app/page-shell-styles'
import { useT } from '~/hooks/use-t'
import { cn } from '@artifactshare/ui/utils'

const ROWS = Array.from({ length: 12 }, (_, row) => `row-${row}`)

const BONE = 'bg-foreground/8 rounded-[var(--r-sm)]'

export function TabLoading() {
  const { t } = useT()
  const { pathname } = useLocation()
  const opening = useNavigation().location?.pathname
  const tab =
    opening === pathname
      ? undefined
      : tabBarNav.find(({ to }) => to === opening)
  const title = tab && t(tab.label)
  return (
    <div role="status">
      {tab && (
        <div
          data-tab-loading
          className="bg-background max-nav:block fixed inset-x-0 top-12 bottom-(--spacing-bottom-tab-bar) z-(--z-under-topbar) hidden overflow-hidden transition-[visibility] delay-300 duration-0 starting:invisible"
        >
          <span className="sr-only">{`${title} ${t('vw.frameLoading')}`}</span>
          <div inert className={listMainClassName}>
            <div className="bg-background [view-transition-name:tab-loading-heading]">
              {tab.to !== '/' && <HomeListBreadcrumb title={title} />}
              <AppPageHeaderTitle>{title}</AppPageHeaderTitle>
            </div>
            {tab.to === '/projects' && (
              <div className="mt-1 flex h-8 flex-col justify-between py-0.5">
                <div className={cn(BONE, 'h-3 w-11/12')} />
                <div className={cn(BONE, 'h-3 w-3/5')} />
              </div>
            )}
            <div className={cn(BONE, 'mt-3 h-7 w-28')} />
            {tab.to === '/files' && <FileRows />}
            {tab.to === '/projects' && <ProjectRows />}
          </div>
        </div>
      )}
    </div>
  )
}

function FileRows() {
  return (
    <div className="border-divider mt-4.5 border-t">
      <div className="flex h-9 items-end px-3 pb-2">
        <div className={cn(BONE, 'h-3 w-8')} />
      </div>
      {ROWS.map((row) => (
        <div key={row} className="flex h-16 items-center gap-3 px-3">
          <div className={cn(BONE, 'size-5 shrink-0')} />
          <RowText />
        </div>
      ))}
    </div>
  )
}

function ProjectRows() {
  return (
    <>
      <div className={cn(BONE, 'mt-7.5 mb-2.5 h-4 w-28')} />
      <div className="border-divider border-t">
        {ROWS.map((row) => (
          <div key={row} className="flex h-16.5 items-center gap-3 px-3">
            <div className="bg-foreground/8 mt-2 size-6.5 shrink-0 self-start rounded-full" />
            <RowText />
          </div>
        ))}
      </div>
    </>
  )
}

function RowText() {
  return (
    <div className="flex flex-1 flex-col gap-2">
      <div className={cn(BONE, 'h-4 w-3/5')} />
      <div className={cn(BONE, 'h-3 w-1/4')} />
    </div>
  )
}
