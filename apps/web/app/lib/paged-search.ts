import type { SearchFailure } from './search-limit'

type Page = { items: ReadonlyArray<{ id: string }>; nextCursor: string | null }

export type PagedSearch<P extends Page> = {
  page: P | undefined
  pending: boolean
  failure: SearchFailure | null
}

export type PagedSearchAction<P extends Page> =
  | { type: 'requested'; keepFailure?: boolean }
  | { type: 'loaded'; page: P; append: boolean; limit?: number }
  | { type: 'failed'; failure: SearchFailure }
  | { type: 'settled' }

export function pagedSearchReducer<P extends Page>(
  state: PagedSearch<P>,
  action: PagedSearchAction<P>,
): PagedSearch<P> {
  switch (action.type) {
    case 'requested':
      return {
        ...state,
        pending: true,
        failure: action.keepFailure ? state.failure : null,
      }
    case 'loaded': {
      if (!action.append || !state.page) return { ...state, page: action.page }
      const seen = new Set(state.page.items.map((item) => item.id))
      const items = [
        ...state.page.items,
        ...action.page.items.filter((item) => !seen.has(item.id)),
      ].slice(0, action.limit)
      return { ...state, page: { ...action.page, items: items as P['items'] } }
    }
    case 'failed':
      return { ...state, failure: action.failure }
    case 'settled':
      return { ...state, pending: false }
  }
}
