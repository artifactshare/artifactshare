import { expect, test } from 'vitest'
import { pagedSearchReducer, type PagedSearch } from './paged-search'
import { SearchRequestError, searchFailure } from './search-limit'

type Page = { items: { id: string }[]; nextCursor: string | null }
const empty: PagedSearch<Page> = {
  page: undefined,
  pending: false,
  failure: null,
}

test('appends only unseen rows and caps the list', () => {
  const first = pagedSearchReducer(empty, {
    type: 'loaded',
    page: { items: [{ id: 'a' }, { id: 'b' }], nextCursor: 'c1' },
    append: false,
  })
  const next = pagedSearchReducer(first, {
    type: 'loaded',
    page: { items: [{ id: 'b' }, { id: 'c' }, { id: 'd' }], nextCursor: null },
    append: true,
    limit: 3,
  })
  expect(next.page).toEqual({
    items: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    nextCursor: null,
  })
})

test('a new request clears the failure unless asked to keep it', () => {
  const failed = pagedSearchReducer(empty, {
    type: 'failed',
    failure: { code: 'invalid_cursor' },
  })
  expect(pagedSearchReducer(failed, { type: 'requested' }).failure).toBeNull()
  expect(
    pagedSearchReducer(failed, { type: 'requested', keepFailure: true })
      .failure,
  ).toEqual({ code: 'invalid_cursor' })
})

test('search failures carry the server code and the daily reset time', () => {
  expect(
    searchFailure(
      new SearchRequestError({
        code: 'search_daily_limit_exceeded',
        retry_at: '2026-12-01T00:00:00.000Z',
      }),
    ),
  ).toEqual({
    code: 'search_daily_limit_exceeded',
    retryAt: '2026-12-01T00:00:00.000Z',
  })
  expect(searchFailure(new TypeError('Failed to fetch'))).toEqual({
    code: 'request_failed',
  })
  expect(searchFailure(new Error('x'), 'invalid_cursor')).toEqual({
    code: 'invalid_cursor',
  })
})
