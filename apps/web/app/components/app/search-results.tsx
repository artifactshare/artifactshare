import {
  SEARCH_DAILY_LIMIT,
  searchFailure,
  searchResetTime,
  type SearchLimitResponse,
} from '~/lib/search-limit'
import { useEffect, useMemo, useReducer, useRef, useState } from 'react'
import { pagedSearchReducer } from '~/lib/paged-search'
import {
  Link,
  useLocation,
  useNavigate,
  useNavigation,
  useNavigationType,
} from 'react-router'
import { Button } from '~/components/ui/button'
import {
  Empty,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
  EmptyDescription,
  EmptyContent,
} from '~/components/ui/empty'
import { CaretRightIcon, MagnifyingGlassIcon } from '@phosphor-icons/react'
import { FileTypeIcon } from './file-type-icon'
import { renderTypeFromKind } from '~/lib/artifact-type'
import { openSearchField } from './search-field'
import { SearchFilterBar } from './search-filters'
import { VisibilityChip } from './visibility-chip'
import { shortVisibilityLabelKey } from '~/lib/visibility-labels'
import { useT } from '~/hooks/use-t'
import { useViewerCalendar } from '~/hooks/use-viewer-calendar'
import {
  reduceSearchKeywords,
  searchApiParams,
  searchConditionSummary,
  readSearchJson,
} from '~/lib/search-query'
import {
  rememberSearch,
  showSearch,
  rememberSearchView,
  recallSearchView,
  searchNavigationState,
} from '~/lib/search-view-state'
import { prepareQuery, searchMatchSpans } from '~/services/search-index/query'
import type { search, searchGroup } from '~/services/search/search.server'

type Result = Exclude<Awaited<ReturnType<typeof search>>, { error: unknown }>
type Group = Exclude<
  Awaited<ReturnType<typeof searchGroup>>,
  { error: unknown }
>
type Item = Result['items'][number]
export type SearchResponse =
  | Awaited<ReturnType<typeof search>>
  | import('~/lib/search-input').SearchValidation
  | SearchLimitResponse
function recordOpen(searchId: string, receipt: string) {
  void fetch(`/api/search-logs/${searchId}/opens`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ receipt }),
    keepalive: true,
  }).catch(() => {})
}
function searchErrorMessage(
  error: { code: string; retry_at?: string },
  t: ReturnType<typeof useT>['t'],
  locale: ReturnType<typeof useT>['locale'],
) {
  if (error.code === SEARCH_DAILY_LIMIT && error.retry_at)
    return t('search.dailyLimit', {
      time: searchResetTime(error.retry_at, locale),
    })
  if (error.code === 'validation_error') return t('search.invalid')
  if (error.code === 'search_capacity_exceeded') return t('search.capacity')
  return t('search.failure')
}

export function SearchResults({
  result,
  actor,
}: {
  result: SearchResponse
  actor: string
}) {
  const { t, locale } = useT(),
    location = useLocation(),
    navigate = useNavigate()
  const params = new URLSearchParams(location.search)
  const limited = 'error' in result && result.error.code === SEARCH_DAILY_LIMIT
  const retryable =
    !limited &&
    'error' in result &&
    result.error.code !== 'search_capacity_exceeded' &&
    result.error.code !== 'validation_error'
  if ('error' in result)
    return (
      <div className="space-y-3">
        <h1 className="text-xl font-semibold tracking-tight">
          {searchHeading(params.get('q') ?? '', [], '', t)}
        </h1>
        <p role="alert">{searchErrorMessage(result.error, t, locale)}</p>
        {!limited && (
          <Button
            variant={retryable ? 'outline' : 'default'}
            onClick={() => openSearchField(params.get('q') ?? '')}
          >
            {t('search.edit')}
          </Button>
        )}
        {!limited && (
          <SearchFilterBar
            params={params}
            facets={undefined}
            selectedScope={undefined}
            actor={actor}
            update={(next) => {
              void navigate(`/search?${next}`, {
                preventScrollReset: true,
                state: searchNavigationState(location),
              })
            }}
          />
        )}
        {retryable && (
          <Button onClick={() => window.location.reload()}>
            {t('search.retry')}
          </Button>
        )}
      </div>
    )
  return (
    <ResultBody
      key={new URLSearchParams(location.search).get('q') ?? ''}
      initial={result}
      actor={actor}
    />
  )
}
function ResultBody({
  initial: loaded,
  actor,
}: {
  initial: Result
  actor: string
}) {
  const { t, tPlural, locale } = useT(),
    location = useLocation(),
    navigate = useNavigate(),
    navigation = useNavigation()
  const [restarted, setRestarted] = useState<{
    source: Result
    result: Result
  }>()
  const initial = restarted?.source === loaded ? restarted.result : loaded
  useEffect(() => {
    if (initial.resume) rememberSearch(location.key, initial.resume, actor)
  }, [initial.resume, location.key, actor])
  useEffect(() => showSearch(location.key), [location.key])
  async function restartSearch() {
    const response = await fetch(
      `/api/search?${searchApiParams(new URLSearchParams(location.search))}`,
    )
    const data = await readSearchJson<SearchResponse>(response)
    setRestarted({ source: loaded, result: data })
  }
  const navigationType = useNavigationType()
  const params = new URLSearchParams(location.search),
    query = params.get('q') ?? ''
  const heading = useRef<HTMLHeadingElement>(null)
  const count = (value: number, relation: string) =>
    relation === 'gte' && value === 0
      ? t('search.countPending')
      : tPlural(relation === 'gte' ? 'search.lower' : 'search.count', value, {
          formatted: value.toLocaleString(locale),
        })
  const total = count(initial.total.value, initial.total.relation)
  const owners = params.getAll('owner')
  const ownerName =
    initial.selectedScope?.owners.find((row) => row.id === owners[0])?.name ??
    initial.facets?.owners.find((row) => row.id === owners[0])?.name ??
    t('search.unavailable')
  const title = searchHeading(query, owners, ownerName, t)
  useEffect(() => {
    if (location.state?.searchSubmission && navigationType !== 'POP')
      heading.current?.focus({ preventScroll: true })
  }, [location.state, navigationType])
  function update(next: URLSearchParams) {
    void navigate(`/search?${next}`, {
      preventScrollReset: true,
      state: searchNavigationState(location),
    })
  }
  function relax(filter: string) {
    const next = new URLSearchParams(params)
    if (filter === 'owners') next.delete('owner')
    if (filter === 'location') next.delete('project')
    if (filter === 'archive') next.set('includeArchived', 'true')
    if (filter === 'date')
      for (const key of ['period', 'dateField', 'from', 'to']) next.delete(key)
    update(next)
  }
  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-baseline gap-2">
        <h1
          ref={heading}
          tabIndex={-1}
          className="text-xl font-semibold tracking-tight"
        >
          {title}
        </h1>
        <span className="text-muted-foreground text-sm">{total}</span>
      </div>
      <p role="status" aria-live="polite" className="sr-only">
        {navigation.state !== 'idle' ? t('search.loading') : total}
      </p>
      <SearchFilterBar
        params={params}
        facets={initial.facets}
        selectedScope={initial.selectedScope}
        actor={actor}
        update={update}
        total={total}
      />
      <SearchNotices
        initial={initial}
        itemsLength={initial.items.length}
        total={total}
        query={query}
        owners={owners}
        ownerName={ownerName}
        scope={searchConditionSummary(params, initial.selectedScope, t)}
        onEdit={() => openSearchField(query)}
        onFewer={() => openSearchField(reduceSearchKeywords(query) ?? query)}
        relax={relax}
        count={count}
        restartSearch={restartSearch}
      />
      <SearchResultListing
        restartSearch={restartSearch}
        key={`${location.search}:${initial.searchLogId}`}
        initial={initial}
        actor={actor}
        query={query}
      />
    </section>
  )
}
const segmenter = new Intl.Segmenter('ja', { granularity: 'grapheme' })
export function Highlight({ text, query }: { text: string; query: string }) {
  const segments = Array.from(segmenter.segment(text))
  const spans = searchMatchSpans(text, query)
  return (
    <>
      {segments.map((part) => {
        return spans.some(
          ([a, b]) => part.index < b && part.index + part.segment.length > a,
        ) ? (
          <mark className="bg-search-highlight text-inherit" key={part.index}>
            {part.segment}
          </mark>
        ) : (
          <span key={part.index}>{part.segment}</span>
        )
      })}
    </>
  )
}
function SearchResultRow({
  item,
  actor,
  query,
  searchId,
  initiallyExpanded,
  restoreDepth,
  onGroupDepth,
  onExpand,
  beforeOpen,
  onRestored,
  restartSearch,
}: {
  restartSearch: () => Promise<void>
  restoreDepth: number
  onGroupDepth: (id: string, depth: number) => void
  initiallyExpanded: boolean
  onExpand: (id: string, open: boolean) => void
  beforeOpen: (anchor: string) => void
  onRestored: (id: string) => void
  item: Item
  actor: string
  query: string
  searchId: string
}) {
  const { t, locale } = useT(),
    location = useLocation()
  const [expanded, setExpanded] = useState(initiallyExpanded)
  const { group, error, retryAt, pending, loadGroup, recover } = useSearchGroup(
    item,
    initiallyExpanded,
    restoreDepth,
    onGroupDepth,
    onRestored,
    restartSearch,
  )
  const { timeZone } = useViewerCalendar()
  const formatter = useMemo(
    () =>
      new Intl.DateTimeFormat(locale, {
        month: '2-digit',
        day: '2-digit',
        timeZone,
      }),
    [locale, timeZone],
  )
  const date = (value: string) => formatter.format(new Date(value))
  const returnTo = `${location.pathname}${location.search}${location.hash}`
  return (
    <li id={`search-file-${item.id}`} className="relative space-y-2 py-4 pl-9">
      <div className="absolute top-4 left-0">
        <FileTypeIcon
          renderType={
            item.artifactKind ? renderTypeFromKind(item.artifactKind) : null
          }
        />
      </div>
      <SearchRowHeader
        item={item}
        actor={actor}
        query={query}
        returnTo={returnTo}
        beforeOpen={beforeOpen}
        searchId={searchId}
        date={date}
      />
      <SearchExcerpt item={item} query={query} />
      {item.groupSize > 1 && (
        <Button
          variant="link"
          className="h-auto p-0 text-sm"
          data-search-group
          aria-expanded={expanded}
          onClick={() => {
            setExpanded((value) => !value)
            onExpand(item.id, !expanded)
            if (
              !group &&
              !expanded &&
              (!retryAt || Date.now() >= Date.parse(retryAt))
            )
              void loadGroup()
          }}
        >
          <CaretRightIcon className={expanded ? 'rotate-90' : ''} />
          {t(
            item.groupSizeRelation === 'gte'
              ? 'search.groupLower'
              : 'search.group',
            {
              n: item.groupSize - 1,
            },
          )}
        </Button>
      )}
      {expanded && (
        <div className="border-divider ml-2 space-y-2 border-l pl-4">
          {group?.items.map((row) => (
            <div
              key={row.id}
              id={`search-file-${row.id}`}
              className="flex flex-wrap gap-3 text-sm"
            >
              <Link
                to={`/a/${row.id}`}
                state={{ galleryReturnTo: returnTo }}
                onClick={() => {
                  beforeOpen(row.id)
                  recordOpen(searchId, row.receipt)
                }}
                className="text-link"
              >
                {row.title}
              </Link>
              <span className="text-muted-foreground ml-auto flex gap-3">
                <span>
                  {t('search.updated', { date: date(row.updatedAt) })}
                </span>
                {row.lastViewedAt && (
                  <span>
                    {t('search.viewed', { date: date(row.lastViewedAt) })}
                  </span>
                )}
              </span>
            </div>
          ))}
          {pending && <p role="status">{t('search.loading')}</p>}
          {error && (
            <div role="alert" className="space-y-3">
              <p>
                {retryAt
                  ? t('search.dailyLimit', {
                      time: searchResetTime(retryAt, locale),
                    })
                  : t(
                      error === 'invalid_cursor'
                        ? 'search.continuationExpired'
                        : 'search.continuation',
                    )}
              </p>
              {!retryAt && (
                <Button disabled={pending} onClick={() => void recover()}>
                  {t(
                    error === 'invalid_cursor'
                      ? 'search.restart'
                      : 'search.retry',
                  )}
                </Button>
              )}
            </div>
          )}
          {group?.nextCursor && !error && (
            <Button
              disabled={pending}
              onClick={() => void loadGroup(group.nextCursor ?? undefined)}
            >
              {t(
                group.total.relation === 'gte'
                  ? 'search.moreLower'
                  : 'search.more',
                {
                  n: Math.max(1, group.total.value - group.items.length - 1),
                },
              )}
            </Button>
          )}
        </div>
      )}
    </li>
  )
}

function SearchRowHeader({
  item,
  actor,
  query,
  returnTo,
  beforeOpen,
  searchId,
  date,
}: {
  item: Item
  actor: string
  query: string
  returnTo: string
  beforeOpen: (id: string) => void
  searchId: string
  date: (value: string) => string
}) {
  const { t } = useT()
  return (
    <>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 space-y-1">
          <Link
            to={`/a/${item.id}`}
            state={{ galleryReturnTo: returnTo }}
            onClick={() => {
              beforeOpen(item.id)
              recordOpen(searchId, item.receipt)
            }}
            className="text-link font-medium break-words"
          >
            <Highlight text={item.title} query={query} />
          </Link>
          <p className="max-nav:hidden text-muted-foreground text-sm">
            {item.ownerId === actor ? t('search.me') : item.ownerName} ·{' '}
            {item.project?.name ??
              t(item.ownerId === actor ? 'home.inboxLabel' : 'search.home')}
          </p>
        </div>
        <div className="max-nav:hidden ml-auto">
          <VisibilityChip
            visibility={item.visibility}
            label={t(shortVisibilityLabelKey(item.visibility))}
          />
        </div>
        <div className="max-nav:hidden text-muted-foreground w-24 shrink-0 space-y-1 text-xs">
          <p>{t('search.updated', { date: date(item.updatedAt) })}</p>
          {item.lastViewedAt && (
            <p>{t('search.viewed', { date: date(item.lastViewedAt) })}</p>
          )}
        </div>
      </div>
      <div className="nav:hidden text-muted-foreground flex flex-wrap items-center gap-x-1 gap-y-1 text-xs">
        <span>{item.ownerId === actor ? t('search.me') : item.ownerName}</span>
        <span aria-hidden="true">·</span>
        <span>
          {item.project?.name ??
            t(item.ownerId === actor ? 'home.inboxLabel' : 'search.home')}
        </span>
        <span aria-hidden="true">·</span>
        <span>{t('search.updated', { date: date(item.updatedAt) })}</span>
        {item.lastViewedAt && (
          <>
            <span aria-hidden="true">·</span>
            <span>{t('search.viewed', { date: date(item.lastViewedAt) })}</span>
          </>
        )}
        <VisibilityChip
          visibility={item.visibility}
          label={t(shortVisibilityLabelKey(item.visibility))}
        />
      </div>
    </>
  )
}

function SearchExcerpt({ item, query }: { item: Item; query: string }) {
  const { t } = useT()
  return (
    <>
      {query.trim() && (
        <p className="text-muted-foreground text-sm">
          {item.hasBody === false ? (
            t('search.bodyless')
          ) : (
            <Highlight text={item.excerpt} query={query} />
          )}
        </p>
      )}
      {item.tier === 'any' && (
        <p className="text-muted-foreground text-xs">
          {t('search.matched', {
            terms: item.matchedKeywords?.join(' · ') ?? '',
          })}
        </p>
      )}
    </>
  )
}

function useSearchGroup(
  item: Item,
  initiallyExpanded: boolean,
  restoreDepth: number,
  onGroupDepth: (id: string, depth: number) => void,
  onRestored: (id: string) => void,
  restartSearch: () => Promise<void>,
) {
  const [{ page: group, pending, failure }, dispatch] = useReducer(
    pagedSearchReducer<Group>,
    { page: undefined, pending: false, failure: null },
  )
  const loadedDepth = useRef(0)
  async function loadGroup(cursor?: string, restoring = false) {
    dispatch({ type: 'requested' })
    try {
      do {
        const response = await fetch(
          `/api/search-groups?${new URLSearchParams({ receipt: item.receipt, ...(cursor ? { cursor } : {}) })}`,
        )
        const data =
          await readSearchJson<Awaited<ReturnType<typeof searchGroup>>>(
            response,
          )
        loadedDepth.current = cursor ? loadedDepth.current + 1 : 1
        onGroupDepth(item.id, loadedDepth.current)
        dispatch({ type: 'loaded', page: data, append: Boolean(cursor) })
        cursor = data.nextCursor ?? undefined
      } while (restoring && cursor && loadedDepth.current < restoreDepth)
    } catch (error) {
      dispatch({ type: 'failed', failure: searchFailure(error) })
    } finally {
      dispatch({ type: 'settled' })
      if (initiallyExpanded) onRestored(item.id)
    }
  }
  const loadGroupRef = useRef(loadGroup)
  useEffect(() => {
    if (initiallyExpanded) void loadGroupRef.current(undefined, true)
  }, [initiallyExpanded])
  async function recover() {
    if (failure?.code !== 'invalid_cursor') {
      await loadGroup(group?.nextCursor ?? undefined)
      return
    }
    dispatch({ type: 'requested', keepFailure: true })
    try {
      await restartSearch()
    } catch (error) {
      dispatch({
        type: 'failed',
        failure: searchFailure(error, 'invalid_cursor'),
      })
    } finally {
      dispatch({ type: 'settled' })
    }
  }
  return {
    group,
    error: failure?.code ?? '',
    retryAt: failure?.retryAt,
    pending,
    loadGroup,
    recover,
  }
}

function searchHeading(
  query: string,
  owners: string[],
  ownerName: string,
  t: ReturnType<typeof useT>['t'],
) {
  if (query.trim()) return t('search.heading', { q: query })
  if (owners.length === 1) return t('search.ownerHeading', { name: ownerName })
  return t('search.fileHeading')
}

function relaxationLabel(filter: string, t: ReturnType<typeof useT>['t']) {
  if (filter === 'owners') return t('search.owner')
  if (filter === 'location') return t('search.project')
  if (filter === 'date') return t('search.period')
  return t('search.archiveFilter')
}

function searchEmptyTitle(
  query: string,
  owners: string[],
  ownerName: string,
  scope: string,
  t: ReturnType<typeof useT>['t'],
) {
  if (owners.length === 1)
    return t(query.trim() ? 'search.zeroOwner' : 'search.zeroOwnerNoQuery', {
      name: ownerName,
      q: query,
    })
  if (query.trim())
    return t(scope ? 'search.zero' : 'search.zeroUnfiltered', { q: query })
  return t(scope ? 'search.zeroNoQuery' : 'search.zeroNoQueryUnfiltered')
}

function SearchNotices({
  initial,
  itemsLength,
  total,
  query,
  owners,
  ownerName,
  scope,
  onEdit,
  onFewer,
  relax,
  count,
  restartSearch,
}: {
  initial: Result
  itemsLength: number
  total: string
  query: string
  owners: string[]
  ownerName: string
  scope: string
  onFewer: () => void
  onEdit: () => void
  relax: (filter: string) => void
  count: (value: number, relation: string) => string
  restartSearch: () => Promise<void>
}) {
  const { t, locale } = useT()
  const isEmpty = !itemsLength && initial.total.value === 0
  const isPending = initial.total.relation === 'gte'
  const relaxationButtons = initial.relaxations.map((row) => (
    <Button
      key={row.filter}
      variant="outline"
      onClick={() => relax(row.filter)}
    >
      {t('search.relax', {
        filter: relaxationLabel(row.filter, t),
        n: count(row.total.value, row.total.relation),
      })}
    </Button>
  ))
  return (
    <>
      {' '}
      {initial.tier === 'any' && (
        <div>
          <h2 className="font-semibold">{t('search.any', { n: total })}</h2>
          <p>
            {t('search.missingAll', {
              q: prepareQuery(query).terms.join(
                locale === 'ja' ? '』『' : '", "',
              ),
            })}
          </p>
        </div>
      )}
      {isEmpty && (
        <Empty data-search-zero>
          <EmptyHeader>
            <EmptyMedia variant="icon">
              <MagnifyingGlassIcon aria-hidden="true" />
            </EmptyMedia>
            <EmptyTitle role="heading" aria-level={2}>
              {isPending
                ? t(
                    query.trim()
                      ? 'search.zeroPending'
                      : 'search.zeroPendingNoQuery',
                    { q: query },
                  )
                : searchEmptyTitle(query, owners, ownerName, scope, t)}
            </EmptyTitle>
            {scope && <p className="text-muted-foreground text-sm">{scope}</p>}
            <EmptyDescription>
              {t(isPending ? 'search.pending' : 'search.searched')}
            </EmptyDescription>
          </EmptyHeader>
          <EmptyContent>
            {isPending && (
              <Button variant="outline" onClick={() => void restartSearch()}>
                {t('search.again')}
              </Button>
            )}
            {relaxationButtons}
            <Button variant="outline" onClick={onEdit}>
              {t('search.edit')}
            </Button>
            {reduceSearchKeywords(query) !== null && (
              <Button variant="outline" onClick={onFewer}>
                {t('search.fewer')}
              </Button>
            )}
          </EmptyContent>
        </Empty>
      )}
      {!isEmpty && !itemsLength && isPending && <p>{t('search.partial')}</p>}
      {!isEmpty && relaxationButtons}
    </>
  )
}

function SearchResultListing({
  restartSearch,
  initial,
  actor,
  query,
}: {
  initial: Result
  actor: string
  query: string
  restartSearch: () => Promise<void>
}) {
  const { t } = useT(),
    location = useLocation(),
    navigationType = useNavigationType()
  const params = new URLSearchParams(location.search)
  const returnKey = `${location.pathname}${location.search}${location.hash}`
  const [restore] = useState(() =>
    navigationType === 'POP'
      ? recallSearchView(location.key)
      : location.state?.galleryFocusFallback
        ? recallSearchView(returnKey)
        : undefined,
  )
  const [depth, setDepth] = useState(1)
  const [restored, setRestored] = useState(!restore)
  const restoredGroups = useMemo(
    () => new Set(restore?.expanded ?? []),
    [restore],
  )
  const expandedGroups = useRef(restoredGroups)
  const groupDepths = useRef<Record<string, number>>({
    ...restore?.groupDepths,
  })
  const [settledGroups, setSettledGroups] = useState(() => new Set<string>())
  const [paged, dispatchPage] = useReducer(
    pagedSearchReducer<{ items: Item[]; nextCursor: string | null }>,
    {
      page: { items: initial.items, nextCursor: initial.nextCursor },
      pending: false,
      failure: null,
    },
  )
  const items = paged.page?.items ?? initial.items
  const cursor = paged.page?.nextCursor ?? null
  const { pending } = paged
  const failure = paged.failure?.code ?? ''
  const retryAt = paged.failure?.retryAt
  const sentinel = useRef<HTMLDivElement>(null),
    nextCursor = useRef(initial.nextCursor),
    busy = useRef(false),
    alive = useRef(true)

  useEffect(() => {
    alive.current = true
    return () => {
      alive.current = false
    }
  }, [])
  async function more() {
    if (!nextCursor.current || busy.current) return
    busy.current = true
    dispatchPage({ type: 'requested' })
    try {
      const api = searchApiParams(params)
      api.set('cursor', nextCursor.current)
      const response = await fetch(`/api/search?${api}`)
      const data = await readSearchJson<SearchResponse>(response)
      if (alive.current) {
        dispatchPage({
          type: 'loaded',
          page: { items: data.items, nextCursor: data.nextCursor },
          append: true,
          limit: 1000,
        })
        nextCursor.current = data.nextCursor
        setDepth((value) => value + 1)
      }
    } catch (error) {
      if (alive.current)
        dispatchPage({ type: 'failed', failure: searchFailure(error) })
    } finally {
      busy.current = false
      if (alive.current) dispatchPage({ type: 'settled' })
    }
  }
  const moreRef = useRef(more)
  useEffect(() => {
    moreRef.current = more
  })
  useEffect(() => {
    const observer = new IntersectionObserver((entries) => {
      if (entries.some((entry) => entry.isIntersecting) && !failure)
        void moreRef.current()
    })
    const node = sentinel.current
    if (node) observer.observe(node)
    return () => observer.disconnect()
  }, [cursor, failure])
  const waitingForGroups = items.some(
    (row) => restoredGroups.has(row.id) && !settledGroups.has(row.id),
  )
  useEffect(() => {
    if (!restore || restored || failure || pending) return
    if (cursor && depth < Math.min(50, restore.depth)) {
      void moreRef.current()
      return
    }
    if (waitingForGroups) return
    const frame = requestAnimationFrame(() => {
      const anchor =
        document.getElementById(`search-file-${restore.anchor}`) ??
        document.getElementById(
          `search-file-${items[Math.min(restore.position, items.length - 1)]?.id}`,
        )
      if (anchor) {
        window.scrollTo({
          top:
            window.scrollY +
            anchor.getBoundingClientRect().top -
            restore.offset,
        })
        if (restore.opened && document.activeElement === document.body)
          document
            .getElementById(`search-file-${restore.opened}`)
            ?.querySelector<HTMLElement>('a[href^="/a/"]')
            ?.focus({ preventScroll: true })
      }
      setRestored(true)
    })
    return () => cancelAnimationFrame(frame)
  }, [
    restore,
    restored,
    depth,
    cursor,
    pending,
    failure,
    waitingForGroups,
    items,
  ])
  function remember(anchor: string, parent = anchor, opened?: string) {
    const element = document.getElementById(`search-file-${anchor}`)
    const view = {
      depth,
      expanded: [...expandedGroups.current],
      groupDepths: { ...groupDepths.current },
      anchor,
      position: items.findIndex((item) => item.id === parent),
      offset: element?.getBoundingClientRect().top ?? 0,
      opened: opened ?? recallSearchView(location.key)?.opened,
    }
    rememberSearchView(location.key, view)
    rememberSearchView(returnKey, view)
  }
  const rememberVisible = useRef(() => {})
  useEffect(() => {
    rememberVisible.current = () => {
      const visible = items.find((item) => {
        const node = document.getElementById(`search-file-${item.id}`)
        return node && node.getBoundingClientRect().bottom > 0
      })
      if (visible) remember(visible.id)
    }
    if (restored) rememberVisible.current()
  })
  useEffect(() => {
    const save = () => rememberVisible.current()
    window.addEventListener('scroll', save, { passive: true })
    // Capture before router click/submit handlers change the active history entry.
    document.addEventListener('click', save, true)
    document.addEventListener('submit', save, true)
    return () => {
      window.removeEventListener('scroll', save)
      document.removeEventListener('click', save, true)
      document.removeEventListener('submit', save, true)
    }
  }, [])
  return (
    <>
      <p role="status" aria-live="polite" className="sr-only">
        {pending ? t('search.loading') : ''}
      </p>
      <ul className="divide-divider divide-y">
        {items.map((item) => (
          <SearchResultRow
            restartSearch={restartSearch}
            key={item.id}
            item={item}
            actor={actor}
            query={query}
            searchId={initial.searchLogId}
            initiallyExpanded={restoredGroups.has(item.id)}
            onExpand={(id, open) => {
              if (open) expandedGroups.current.add(id)
              else expandedGroups.current.delete(id)
            }}
            restoreDepth={restore?.groupDepths?.[item.id] ?? 1}
            onGroupDepth={(id, pages) => {
              groupDepths.current[id] = pages
            }}
            beforeOpen={(anchor) => remember(anchor, item.id, anchor)}
            onRestored={(id) =>
              setSettledGroups((current) => new Set([...current, id]))
            }
          />
        ))}
      </ul>
      {failure && (
        <SearchContinuationFailure
          failure={failure}
          retryAt={retryAt}
          more={more}
        />
      )}
      {cursor && !failure && (
        <div ref={sentinel}>
          <Button
            data-search-load-more
            disabled={pending}
            variant="ghost"
            onClick={() => void more()}
          >
            {t(pending ? 'search.loading' : 'search.loadMore')}
          </Button>
        </div>
      )}
      {initial.total.relation === 'gte' && initial.total.value === 1000 && (
        <p className="text-muted-foreground text-sm">
          {t(
            params.get('sort') === 'newest' ||
              (!query.trim() && params.has('owner') && !params.has('sort'))
              ? 'search.capNewest'
              : 'search.cap',
          )}
        </p>
      )}
    </>
  )
}

function SearchContinuationFailure({
  failure,
  retryAt,
  more,
}: {
  failure: string
  retryAt?: string
  more: () => Promise<void>
}) {
  const { t, locale } = useT()
  return (
    <div role="alert" className="space-y-3">
      <p>
        {retryAt
          ? t('search.dailyLimit', { time: searchResetTime(retryAt, locale) })
          : t(
              failure === 'invalid_cursor'
                ? 'search.continuationExpired'
                : 'search.continuation',
            )}
      </p>
      {!retryAt && (
        <Button
          onClick={() =>
            failure === 'invalid_cursor'
              ? window.location.reload()
              : void more()
          }
        >
          {t(failure === 'invalid_cursor' ? 'search.restart' : 'search.retry')}
        </Button>
      )}
    </div>
  )
}
