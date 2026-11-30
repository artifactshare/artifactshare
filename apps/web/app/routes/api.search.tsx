import {
  isSearchFailure,
  searchFailure,
  searchFailureResponse,
  searchNoStoreMiddleware,
} from '~/services/search/search-response.server'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { parseSearchInput } from '~/lib/search-input'
import { search } from '~/services/search/search.server'
import { withSearchTiming } from '~/services/search/search-timing.server'
import type { Route } from './+types/api.search'
export const middleware = [searchNoStoreMiddleware, requireUserApiMiddleware]
export async function loader({ url, context }: Route.LoaderArgs) {
  const user = requireUser(context)
  const input = parseSearchInput(url.searchParams)
  const headers = { 'Cache-Control': 'private, no-store' }
  if ('error' in input) return Response.json(input, { status: 400, headers })
  const { value: result, serverTiming } = await withSearchTiming(
    'api-search',
    (db, indexes) => search(db, indexes, user.id, input),
    searchFailure,
  )
  if (isSearchFailure(result))
    return searchFailureResponse(result, {
      serverTiming,
      ...(input.resume ? { actor: user.id } : {}),
    })
  return Response.json(input.resume ? { ...result, actor: user.id } : result, {
    status: 'error' in result ? 400 : 200,
    headers: { ...headers, 'Server-Timing': serverTiming },
  })
}
