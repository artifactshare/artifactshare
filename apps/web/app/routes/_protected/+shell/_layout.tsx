import { Outlet, useMatches } from 'react-router'
import { PageTransition } from '~/components/app/page-transition'
import type { Route } from './+types/_layout'
import { APP_SHELL_ROUTE_ID, AppShell } from '../+components/app-shell'
import { loadAppShell } from '../+lib/app-shell.server'
import { appShellShouldRevalidate } from '../+lib/app-shell-revalidation'

export function loader({ context }: Route.LoaderArgs) {
  return loadAppShell(context)
}

export const shouldRevalidate = appShellShouldRevalidate

export default function AppShellLayout({ loaderData }: Route.ComponentProps) {
  const matches = useMatches()
  const page =
    matches[matches.findIndex(({ id }) => id === APP_SHELL_ROUTE_ID) + 1]
  return (
    <AppShell data={loaderData}>
      <PageTransition page={`${page?.id}:${page?.pathname}`}>
        <Outlet />
      </PageTransition>
    </AppShell>
  )
}
