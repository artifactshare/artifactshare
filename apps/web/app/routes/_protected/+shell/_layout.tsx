import { Outlet } from 'react-router'
import type { PageFrameHandle } from '~/components/app/page-transition'
import type { Route } from './+types/_layout'
import { AppShell, type AppShellData } from '../+components/app-shell'
import { loadAppShell } from '../+lib/app-shell.server'
import { appShellShouldRevalidate } from '../+lib/app-shell-revalidation'

export function loader({ context }: Route.LoaderArgs) {
  return loadAppShell(context)
}

export const shouldRevalidate = appShellShouldRevalidate

export const handle: PageFrameHandle = {
  pageFrame: (loaderData, page) => (
    <AppShell data={loaderData as AppShellData}>{page}</AppShell>
  ),
}

export default function AppShellLayout() {
  return <Outlet />
}
