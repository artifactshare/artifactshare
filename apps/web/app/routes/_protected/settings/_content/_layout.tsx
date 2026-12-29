import {
  isRouteErrorResponse,
  Link,
  Outlet,
  useLocation,
  useOutletContext,
} from 'react-router'
import type { SettingsLayoutContext } from '../_layout'
import {
  Empty,
  EmptyHeader,
  EmptyTitle,
  EmptyDescription,
} from '@artifactshare/ui/empty'
import { focusReturnTargetClassName } from '~/components/app/page-shell-styles'
import { Button } from '@artifactshare/ui/button'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
import { useT } from '~/hooks/use-t'

export default function SettingsContent() {
  return <Outlet context={useOutletContext<SettingsLayoutContext>()} />
}

function focusOnMount(node: HTMLHeadingElement | null) {
  node?.focus()
}

export function ErrorBoundary({ error }: { error: unknown }) {
  const { t } = useT()
  const { pathname, search } = useLocation()
  const status = isRouteErrorResponse(error) ? error.status : undefined
  const key =
    status === 403 ? 'forbidden' : status === 404 ? 'missing' : 'unexpected'
  const bots = key === 'forbidden' && pathname === '/settings/bots'
  const title = t(`settings.error.${key}.title`)
  const retry = key === 'unexpected'
  return (
    <Empty data-screen-capture-error="settings-error-boundary">
      <title>{`${title} · Artifact Share`}</title>
      <EmptyHeader>
        <EmptyTitle>
          <h2
            ref={focusOnMount}
            tabIndex={-1}
            className={`text-foreground m-0 text-xl font-semibold ${focusReturnTargetClassName}`}
          >
            {title}
          </h2>
        </EmptyTitle>
        <EmptyDescription>
          <Stack gap="2">
            <span>{t(`settings.error.${key}.description`)}</span>
            {bots ? <span>{t('settings.error.forbidden.bots')}</span> : null}
          </Stack>
        </EmptyDescription>
      </EmptyHeader>
      <Inline gap="2" justify="center" wrap>
        {retry ? (
          <Button asChild className="max-sm:min-h-11">
            <Link reloadDocument to={`${pathname}${search}`}>
              {t('root.error.retry')}
            </Link>
          </Button>
        ) : null}
        <Button asChild variant="secondary" className="max-sm:min-h-11">
          <Link to="/settings">{t('settings.error.back')}</Link>
        </Button>
        {bots ? (
          <Button asChild variant="secondary" className="max-sm:min-h-11">
            <Link to="/projects">
              {t('settings.error.forbidden.bots.back')}
            </Link>
          </Button>
        ) : null}
      </Inline>
    </Empty>
  )
}
