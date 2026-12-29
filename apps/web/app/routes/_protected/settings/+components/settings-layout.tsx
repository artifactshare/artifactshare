import { Link, useLocation } from 'react-router'
import {
  BreadcrumbItem,
  BreadcrumbLink,
  BreadcrumbList,
  BreadcrumbPage,
  BreadcrumbSeparator,
} from '@artifactshare/ui/breadcrumb'
import { PageBreadcrumb } from '~/components/app/page-breadcrumb'
import { SettingsOutlet } from './settings-outlet'
import { SettingsNav, useSettingsNavPlace } from './settings-nav'
import { PageHeader } from '~/components/form/page-header'
import { Stack } from '~/components/layout/stack'
import { SettingsPage } from '~/components/form/settings-page'
import { useT } from '~/hooks/use-t'
import { useReloadOnBackForwardRestore } from '~/hooks/use-reload-on-back-forward-restore'
import { settingsMainClassName } from '~/components/app/page-shell-styles'
import type { SettingsLoaderData } from '../_layout'

export default function SettingsLayout({
  loaderData,
}: {
  loaderData: SettingsLoaderData
}) {
  const { pathname } = useLocation()
  const { t } = useT()
  useReloadOnBackForwardRestore()
  const { current, shellPath } = useSettingsNavPlace({
    pathname,
    currentUserIsAdmin: loaderData.currentUserIsAdmin,
    workspaceKind: loaderData.kind,
    skillsEnabled: loaderData.skillsEnabled,
  })
  const pageTitle = t(current?.label ?? 'team.settings')

  return (
    <main className={settingsMainClassName}>
      <SettingsPage>
        <div>
          <PageBreadcrumb aria-label={t('project.location')}>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbLink asChild>
                  <Link to="/">{loaderData.workspace.name}</Link>
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator />
              <BreadcrumbItem>
                <BreadcrumbLink asChild>
                  <Link to={shellPath}>{t('team.settings')}</Link>
                </BreadcrumbLink>
              </BreadcrumbItem>
              <BreadcrumbSeparator className="max-stack:hidden" />
              <BreadcrumbItem className="max-stack:hidden">
                <BreadcrumbPage>{pageTitle}</BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </PageBreadcrumb>
          <PageHeader title={pageTitle} headingId="settings-page-heading" />
        </div>

        <SettingsNav
          currentUserIsAdmin={loaderData.currentUserIsAdmin}
          workspaceKind={loaderData.kind}
          skillsEnabled={loaderData.skillsEnabled}
        >
          <Stack gap="4">
            <SettingsOutlet key={pathname} shell={loaderData} />
          </Stack>
        </SettingsNav>
      </SettingsPage>
    </main>
  )
}
