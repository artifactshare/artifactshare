import { useState, type ReactNode } from 'react'
import { useNavigation } from 'react-router'
import { Button } from '@artifactshare/ui/button'
import {
  CaretDownIcon,
  FunnelIcon,
  MagnifyingGlassIcon,
  XIcon,
} from '@phosphor-icons/react'
import {
  Popover,
  PopoverTrigger,
  PopoverContent,
} from '@artifactshare/ui/popover'
import { Checkbox } from '@artifactshare/ui/checkbox'
import { RadioGroup, RadioGroupItem } from '@artifactshare/ui/radio-group'
import { Input } from '@artifactshare/ui/input'
import {
  Sheet,
  SheetContent,
  SheetTitle,
  SheetDescription,
  SheetTrigger,
  SheetClose,
} from '@artifactshare/ui/sheet'
import { useDebouncedRequest } from '~/hooks/use-debounced-request'
import { useT } from '~/hooks/use-t'
import {
  clearSearchFilters,
  searchDateValue,
  searchConditionParts,
  defaultSearchSort,
} from '~/lib/search-query'
import type { search } from '~/services/search/search.server'

type Result = Exclude<Awaited<ReturnType<typeof search>>, { error: unknown }>

export function SearchFilterBar({
  params,
  facets,
  selectedScope,
  actor,
  update,
  total,
}: {
  params: URLSearchParams
  facets: Result['facets']
  selectedScope: Result['selectedScope']
  actor: string
  update: (params: URLSearchParams) => void
  total?: string
}) {
  const { t } = useT()
  const navigation = useNavigation()
  const [sheet, setSheet] = useState(false)
  const filters = (
    <SearchFilters
      params={params}
      facets={facets}
      selectedScope={selectedScope}
      actor={actor}
      update={update}
    />
  )
  const mobileConditions = searchConditionParts(params, selectedScope, t, {
    includeSort: true,
  })
    .filter((part) => part.key !== 'owner' && part.key !== 'project')
    .map((part) => part.label)
    .join(' · ')
  return (
    <>
      <div className="max-nav:hidden">{filters}</div>
      <div className="nav:hidden flex flex-wrap items-center gap-2">
        <Sheet open={sheet} onOpenChange={setSheet}>
          <SheetTrigger asChild>
            <Button
              data-search-filters
              variant="outline"
              size="sm"
              className="rounded-full"
            >
              <FunnelIcon />
              {t('search.filters')}
            </Button>
          </SheetTrigger>
          <SheetContent
            side="bottom"
            className="flex max-h-(--height-search-filter-sheet) flex-col rounded-t-xl p-4"
            style={{
              paddingBottom:
                'max(var(--spacing-4), env(safe-area-inset-bottom))',
            }}
          >
            <div className="flex shrink-0 items-center justify-between">
              <SheetTitle>{t('search.filters')}</SheetTitle>
              <Button
                variant="ghost"
                onClick={() => update(clearSearchFilters(params))}
              >
                {t('search.clearAll')}
              </Button>
            </div>
            <SheetDescription
              className="shrink-0"
              role="status"
              aria-live="polite"
              aria-atomic="true"
            >
              {navigation.state !== 'idle'
                ? t('search.loading')
                : (total ?? t('search.failure'))}
            </SheetDescription>
            <div
              data-search-filter-scroll
              className="min-h-0 flex-1 overflow-y-auto"
            >
              <SearchFilters
                params={params}
                facets={facets}
                selectedScope={selectedScope}
                actor={actor}
                update={update}
                clearAll
              />
            </div>
            <SheetClose asChild>
              <Button
                data-search-show-results
                className="w-full shrink-0"
                aria-busy={navigation.state !== 'idle'}
              >
                {navigation.state !== 'idle'
                  ? t('search.loading')
                  : total
                    ? t('search.show', { n: total })
                    : t('search.closeFilters')}
              </Button>
            </SheetClose>
          </SheetContent>
        </Sheet>
        <SelectedFilters
          params={params}
          facets={facets}
          selectedScope={selectedScope}
          update={update}
        />
        {mobileConditions && (
          <span
            data-search-conditions
            className="text-muted-foreground text-sm"
          >
            {mobileConditions}
          </span>
        )}
      </div>
    </>
  )
}

function useFacetChoices(
  kind: 'owners' | 'projects',
  includeArchived: boolean,
) {
  const [name, setName] = useState('')
  const [retry, setRetry] = useState(0)
  const [response, setResponse] = useState<{
    key: string
    choices: Array<{ id: string; name: string }>
    failed: boolean
  }>({ key: '', choices: [], failed: false })
  const key = `${name}:${includeArchived}:${retry}`
  useDebouncedRequest(
    name.trim() ? `${kind}:${key}` : null,
    150,
    (signal) =>
      fetch(
        `/api/search-suggestions?q=${encodeURIComponent(name)}&includeArchived=${includeArchived}`,
        { signal },
      ).then((reply) => {
        if (!reply.ok) throw new Error('suggestions')
        return reply.json<{
          owners: Array<{ id: string; name: string }>
          projects: Array<{ id: string; name: string }>
        }>()
      }),
    {
      onResult: (data) =>
        setResponse({ key, choices: data[kind], failed: false }),
      onError: () => setResponse((old) => ({ ...old, key, failed: true })),
    },
  )
  return {
    name,
    setName,
    choices: response.choices,
    status: !name.trim()
      ? 'idle'
      : response.key !== key
        ? 'loading'
        : response.failed
          ? 'error'
          : 'ready',
    retry: () => setRetry((value) => value + 1),
  }
}
function FacetLookupStatus({
  lookup,
}: {
  lookup: ReturnType<typeof useFacetChoices>
}) {
  const { t } = useT()
  if (lookup.status !== 'error' && lookup.status !== 'loading') return null
  return (
    <div role={lookup.status === 'error' ? 'alert' : 'status'}>
      <p>
        {t(
          lookup.status === 'error' ? 'search.lookupFailure' : 'search.loading',
        )}
      </p>
      {lookup.choices.length > 0 && <p>{t('search.previousChoices')}</p>}
      {lookup.status === 'error' && (
        <Button onClick={lookup.retry}>{t('search.retry')}</Button>
      )}
    </div>
  )
}

function hasSearchFilters(params: URLSearchParams) {
  return (
    ['owner', 'project', 'period'].some((key) => params.has(key)) ||
    params.get('includeArchived') === 'true'
  )
}

function SearchFilters({
  params,
  facets,
  selectedScope,
  actor,
  update,
  clearAll = false,
}: {
  clearAll?: boolean
  params: URLSearchParams
  facets: Result['facets']
  selectedScope: Result['selectedScope']
  actor: string
  update: (params: URLSearchParams) => void
}) {
  const { t } = useT()
  const includeArchived = params.get('includeArchived') === 'true'
  const ownerLookup = useFacetChoices('owners', includeArchived)
  const projectLookup = useFacetChoices('projects', includeArchived)
  const change = (key: string, value: string) => {
    const next = new URLSearchParams(params)
    if (value) next.set(key, value)
    else next.delete(key)
    if (key === 'period') {
      next.delete('from')
      next.delete('to')
      if (value) next.set('dateField', next.get('dateField') ?? 'updated')
    }
    if (key === 'from' || key === 'to') {
      next.set('period', 'custom')
      next.set('dateField', next.get('dateField') ?? 'updated')
      next.delete('days')
    }
    update(next)
  }
  const selectedSet = new Set(params.getAll('owner'))
  const selected = params.getAll('owner'),
    project = params.get('project') ?? ''
  const ownerChoices = ownerLookup.name
    ? ownerLookup.choices
    : (facets?.owners ?? [])
  const projectChoices = projectLookup.name
    ? projectLookup.choices
    : (facets?.projects ?? [])
  const countLabel = (row: { id?: string; count?: number }) =>
    row.count === undefined ? '' : ` (${row.count})`
  return (
    <div
      className={clearAll ? 'space-y-5' : 'flex flex-wrap items-center gap-2'}
    >
      <FilterMenu label={t('search.owner')} inline={clearAll} menu="owner">
        <div className="space-y-3" data-search-owner>
          <div className="relative">
            <MagnifyingGlassIcon
              aria-hidden="true"
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
            />
            <Input
              className="pl-9"
              aria-label={t('search.owner')}
              placeholder={t('search.ownerPlaceholder')}
              value={ownerLookup.name}
              onChange={(event) => ownerLookup.setName(event.target.value)}
            />
          </div>
          <FacetLookupStatus lookup={ownerLookup} />
          {[
            ...ownerChoices,
            ...selected
              .filter((id) => !ownerChoices.some((row) => row.id === id))
              .map((id) => ({
                id,
                name:
                  selectedScope?.owners.find((row) => row.id === id)?.name ??
                  t('search.unavailable'),
              })),
          ].map((row) => (
            <label key={row.id} className="flex items-center gap-2 text-sm">
              <Checkbox
                checked={selectedSet.has(row.id)}
                onCheckedChange={() => {
                  const next = new URLSearchParams(params)
                  next.delete('owner')
                  for (const id of selectedSet.has(row.id)
                    ? selected.filter((ownerId) => ownerId !== row.id)
                    : [...selected, row.id])
                    next.append('owner', id)
                  update(next)
                }}
              />
              {row.id === actor ? t('search.me') : row.name}
              {countLabel(row)}
            </label>
          ))}
        </div>
      </FilterMenu>
      <FilterMenu label={t('search.project')} inline={clearAll}>
        <div className="space-y-3">
          <div className="relative">
            <MagnifyingGlassIcon
              aria-hidden="true"
              className="text-muted-foreground pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2"
            />
            <Input
              className="pl-9"
              aria-label={t('search.project')}
              placeholder={t('search.projectPlaceholder')}
              value={projectLookup.name}
              onChange={(event) => projectLookup.setName(event.target.value)}
            />
          </div>
          <FacetLookupStatus lookup={projectLookup} />
          <RadioGroup
            aria-label={t('search.project')}
            value={project || 'all'}
            onValueChange={(value) =>
              change('project', value === 'all' ? '' : value)
            }
          >
            {[
              { id: 'all', name: t('search.allProjects') },
              {
                id: 'home',
                name: t('search.home'),
                count: facets?.projects.find((row) => row.id === 'home')?.count,
              },
              ...projectChoices.filter((row) => row.id !== 'home'),
              ...(project &&
              project !== 'home' &&
              !projectChoices.some((row) => row.id === project)
                ? [
                    {
                      id: project,
                      name:
                        selectedScope?.projects.find(
                          (row) => row.id === project,
                        )?.name ?? t('search.unavailable'),
                    },
                  ]
                : []),
            ].map((row) => (
              <label
                key={row.id}
                className="flex items-center gap-2 py-1 text-sm"
              >
                <RadioGroupItem value={row.id} />
                {row.name}
                {countLabel(row)}
              </label>
            ))}
          </RadioGroup>
          <label className="flex gap-2 text-sm">
            <Checkbox
              checked={params.get('includeArchived') === 'true'}
              onCheckedChange={(checked) =>
                change('includeArchived', String(checked === true))
              }
            />
            {t('search.archived')}
          </label>
        </div>
      </FilterMenu>
      <DateSortFilters params={params} change={change} inline={clearAll} />
      {!clearAll && (
        <SelectedFilters
          params={params}
          selectedScope={selectedScope}
          facets={facets}
          update={update}
        />
      )}
      {!clearAll && hasSearchFilters(params) && (
        <Button
          variant="ghost"
          onClick={() => update(clearSearchFilters(params))}
        >
          {t('search.remove')}
        </Button>
      )}
    </div>
  )
}

function FilterMenu({
  label,
  inline,
  children,
  sort = false,
  menu,
}: {
  label: string
  inline: boolean
  children: ReactNode
  sort?: boolean
  menu?: 'owner'
}) {
  const [open, setOpen] = useState(false)
  if (inline)
    return (
      <section className="space-y-3">
        <h3 className="text-sm font-medium">{label}</h3>
        {children}
      </section>
    )
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          data-search-sort={sort || undefined}
          data-search-menu={menu}
          variant="outline"
          size="sm"
          className={sort ? 'order-last ml-auto rounded-full' : 'rounded-full'}
        >
          {label}
          <CaretDownIcon />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        className="max-h-96 overflow-y-auto"
        onClick={
          sort
            ? (event) => {
                if ((event.target as HTMLElement).closest('[role="radio"]'))
                  setOpen(false)
              }
            : undefined
        }
      >
        {children}
      </PopoverContent>
    </Popover>
  )
}
function SelectedFilters({
  params,
  selectedScope,
  facets,
  update,
}: {
  params: URLSearchParams
  selectedScope: Result['selectedScope']
  facets: Result['facets']
  update: (params: URLSearchParams) => void
}) {
  const { t } = useT()
  const choices = [
    ...params.getAll('owner').map((id) => ({
      key: 'owner',
      id,
      name:
        selectedScope?.owners.find((row) => row.id === id)?.name ??
        facets?.owners.find((row) => row.id === id)?.name ??
        t('search.unavailable'),
    })),
    ...(params.has('project')
      ? [
          {
            key: 'project',
            id: params.get('project')!,
            name:
              params.get('project') === 'home'
                ? t('search.home')
                : (selectedScope?.projects.find(
                    (row) => row.id === params.get('project'),
                  )?.name ??
                  facets?.projects.find(
                    (row) => row.id === params.get('project'),
                  )?.name ??
                  t('search.unavailable')),
          },
        ]
      : []),
  ]
  return (
    <>
      {choices.map((row) => (
        <Button
          key={row.key + row.id}
          size="sm"
          variant="secondary"
          className="max-w-full rounded-full"
          onClick={() => {
            const next = new URLSearchParams(params)
            next.delete(row.key, row.id)
            update(next)
          }}
        >
          <span className="truncate">
            {t(row.key === 'owner' ? 'search.owner' : 'search.project')}:{' '}
            {row.name}
          </span>
          <XIcon aria-label={t('search.removeNamed', { name: row.name })} />
        </Button>
      ))}
    </>
  )
}
function DateSortFilters({
  params,
  change,
  inline,
}: {
  params: URLSearchParams
  change: (key: string, value: string) => void
  inline: boolean
}) {
  const { t } = useT()
  const [customFor, setCustomFor] = useState<string>()
  const customOpen = customFor === params.toString()
  const sort = params.get('sort') ?? defaultSearchSort(params)
  return (
    <>
      <FilterMenu label={t('search.period')} inline={inline}>
        <div className="space-y-4">
          <RadioGroup
            aria-label={t('search.dateField')}
            value={params.get('dateField') ?? 'updated'}
            onValueChange={(value) => change('dateField', value)}
          >
            {(['updated', 'viewed'] as const).map((value) => (
              <label key={value} className="flex items-center gap-2 text-sm">
                <RadioGroupItem value={value} />
                {t(
                  value === 'updated'
                    ? 'search.updatedField'
                    : 'search.viewedField',
                )}
              </label>
            ))}
          </RadioGroup>
          <RadioGroup
            aria-label={t('search.period')}
            value={customOpen ? 'custom' : (params.get('period') ?? 'all')}
            onValueChange={(value) => {
              setCustomFor(value === 'custom' ? params.toString() : undefined)
              if (value !== 'custom')
                change('period', value === 'all' ? '' : value)
            }}
          >
            {(
              [
                ['all', 'search.allTime'],
                ['7', 'search.days7'],
                ['30', 'search.days30'],
                ['90', 'search.days90'],
                ['custom', 'search.custom'],
              ] as const
            ).map(([value, label]) => (
              <label
                key={value}
                className="flex items-center gap-2 py-1 text-sm"
              >
                <RadioGroupItem value={value} />
                {t(label)}
              </label>
            ))}
          </RadioGroup>
          {(customOpen || params.get('period') === 'custom') && (
            <div className="space-y-2">
              <Input
                type="date"
                aria-label={t('search.from')}
                value={searchDateValue(params.get('from'))}
                onChange={(event) => change('from', event.target.value)}
              />
              <Input
                type="date"
                aria-label={t('search.to')}
                value={searchDateValue(params.get('to'), true)}
                onChange={(event) => change('to', event.target.value)}
              />
            </div>
          )}
        </div>
      </FilterMenu>
      <FilterMenu
        label={t(
          inline
            ? 'search.sort'
            : sort === 'newest'
              ? 'search.newest'
              : 'search.relevance',
        )}
        inline={inline}
        sort
      >
        <RadioGroup
          aria-label={t('search.sort')}
          value={sort}
          onValueChange={(value) => change('sort', value)}
        >
          {(['relevance', 'newest'] as const).map((value) => (
            <label key={value} className="flex items-center gap-2 py-1 text-sm">
              <RadioGroupItem data-search-sort-value={value} value={value} />
              {t(value === 'relevance' ? 'search.relevance' : 'search.newest')}
            </label>
          ))}
        </RadioGroup>
      </FilterMenu>
    </>
  )
}
