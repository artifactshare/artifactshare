import {
  isSearchFailure,
  searchFailure,
  searchFailureResponse,
  searchNoStoreMiddleware,
} from '~/services/search/search-response.server'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { parseSearchInput } from '~/lib/search-input'
import { searchSuggestions } from '~/services/search/search.server'
import { withSearchTiming } from '~/services/search/search-timing.server'
import type { Route } from './+types/api.search-suggestions'
export const middleware = [searchNoStoreMiddleware, requireUserApiMiddleware]
export async function loader({ url, context }: Route.LoaderArgs) {
  const user = requireUser(context)
  const input = parseSearchInput(url.searchParams)
  const headers = { 'Cache-Control': 'private, no-store' }
  if ('error' in input) return Response.json(input, { status: 400, headers })
  const { value: result, serverTiming } = await withSearchTiming(
    'suggestions',
    (db, indexes) => searchSuggestions(db, indexes, user, input),
    searchFailure,
  )
  if (isSearchFailure(result))
    return searchFailureResponse(result, { serverTiming })
  return Response.json(result, {
    status: 'error' in result ? 400 : 200,
    headers: { ...headers, 'Server-Timing': serverTiming },
  })
}
