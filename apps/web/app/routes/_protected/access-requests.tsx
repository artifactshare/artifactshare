import { redirect, useNavigate, useSearchParams } from 'react-router'
import { AccessRequestsSheet } from '~/components/app/access-requests-sheet'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { getReceivedAccessRequestTarget } from '~/modules/sharing'
import type { Route } from './+types/access-requests'
import { pageTitleMeta } from '~/lib/page-title'
import { useT } from '~/hooks/use-t'
import { listMainClassName } from '~/components/app/page-shell-styles'
import {
  AppPageHeader,
  AppPageHeaderMain,
  AppPageHeaderTitle,
} from '~/components/app/app-page-header'
export async function loader({ url, context }: Route.LoaderArgs) {
  const requestId = url.searchParams.get('request')
  if (!requestId) return null

  const user = requireUser(context)
  const target = await getReceivedAccessRequestTarget(
    createDb(),
    requestId,
    user,
  )
  if (!target?.canView) return null

  const destination = new URL(
    `/a/${encodeURIComponent(target.shareableId)}`,
    url,
  )
  destination.searchParams.set('access-request', requestId)
  return redirect(`${destination.pathname}${destination.search}`)
}

export default function AccessRequestsPage() {
  const navigate = useNavigate()
  const [searchParams] = useSearchParams()
  const requestId = searchParams.get('request')
  const { t } = useT()
  return (
    <main className={listMainClassName}>
      <AppPageHeader>
        <AppPageHeaderMain>
          <AppPageHeaderTitle>{t('accessRequests.title')}</AppPageHeaderTitle>
        </AppPageHeaderMain>
      </AppPageHeader>
      <AccessRequestsSheet
        key={requestId ?? 'list'}
        open
        initialRequestId={requestId}
        onOpenChange={(open) => {
          if (!open) navigate('/')
        }}
      />
    </main>
  )
}

export const meta = pageTitleMeta('accessRequests.title')
