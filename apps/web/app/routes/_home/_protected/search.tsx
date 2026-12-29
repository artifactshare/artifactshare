import { useT } from '~/hooks/use-t'
import { Button } from '@artifactshare/ui/button'
import { requireUser } from '~/middleware/context'
import { parseSearchQuery } from '~/lib/search-query'
import { continueReturnedSearch } from '~/lib/search-view-state'
import { search } from '~/services/search/search.server'
import { withSearchTiming } from '~/services/search/search-timing.server'
import { data, type HeadersFunction } from 'react-router'
import {
  searchFailure,
  searchNoStoreMiddleware,
} from '~/services/search/search-response.server'
import { SearchResults } from '~/components/app/search-results'
import type { Route } from './+types/search'
import { catalogPageTitle } from '~/lib/page-title'

export const middleware = [searchNoStoreMiddleware]
export async function loader({ url, context }: Route.LoaderArgs) {
  const user = requireUser(context),
    input = parseSearchQuery(url.searchParams)
  if ('error' in input) return { result: input, actor: user.id }
  const { value: result, serverTiming } = await withSearchTiming(
    'search',
    (db, indexes) => search(db, indexes, user.id, input, 'screen'),
    (error) => {
      const failure = searchFailure(error)
      if (!failure) return undefined
      return failure.reason === 'daily-limit'
        ? { error: failure.error }
        : {
            error: {
              code: 'search_capacity_exceeded' as const,
              hint: 'Narrow the query.',
            },
          }
    },
  )
  return data(
    { result, actor: user.id },
    {
      status:
        'error' in result && result.error.code === 'search_daily_limit_exceeded'
          ? 429
          : 200,
      headers: {
        ...('error' in result && 'details' in result.error
          ? { 'Retry-After': String(result.error.details.retry_after_seconds) }
          : {}),
        'Cache-Control': 'private, no-store',
        'Server-Timing': serverTiming,
      },
    },
  )
}
export function clientLoader({
  request,
  serverLoader,
}: Route.ClientLoaderArgs) {
  return continueReturnedSearch(request, serverLoader)
}
export const headers: HeadersFunction = ({ parentHeaders, loaderHeaders }) => {
  const responseHeaders = new Headers(parentHeaders)
  const timing = loaderHeaders.get('Server-Timing')
  if (timing) responseHeaders.append('Server-Timing', timing)
  for (const key of ['Cache-Control', 'Retry-After']) {
    const value = loaderHeaders.get(key)
    if (value) responseHeaders.set(key, value)
  }
  return responseHeaders
}
export default function SearchPage({ loaderData }: Route.ComponentProps) {
  return <SearchResults {...loaderData} />
}

export function ErrorBoundary() {
  const { t } = useT()
  return (
    <div role="alert">
      <p>{t('search.failure')}</p>
      <Button onClick={() => window.location.reload()}>
        {t('search.retry')}
      </Button>
    </div>
  )
}

export function meta({ matches, location }: Route.MetaArgs) {
  const query = new URLSearchParams(location.search).get('q')?.trim()
  return query
    ? catalogPageTitle(matches, 'search.heading', { q: query })
    : catalogPageTitle(matches, 'search.fileHeading')
}
