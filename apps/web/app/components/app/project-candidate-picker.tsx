import type {
  ProjectCandidatePurpose,
  ProjectCandidatesResponse,
} from '~/modules/organize'
import { responseJson } from '~/lib/response-json'
import { useId, useMemo, useRef, useState } from 'react'
import { ProjectScopeChip } from '~/components/app/visibility-chip'
import { Button } from '@artifactshare/ui/button'
import { Input } from '@artifactshare/ui/input'
import { useAdjustOnChange } from '~/hooks/use-adjust-on-change'
import { useDebouncedRequest } from '~/hooks/use-debounced-request'
import { useT } from '~/hooks/use-t'
import { PROJECT_CANDIDATE_SEARCH_THRESHOLD } from '~/lib/project-candidates'
import { cn } from '@artifactshare/ui/utils'
import { lockedClassName } from '@artifactshare/ui/locked-class-name'

export type ProjectCandidateOption = {
  id: string
  name: string
  baseVisibility: 'workspace' | 'private'
  updatedAt: string
  effects?: { hasGuests: boolean; slackChannel: string | null }
}

type Page = {
  projects: ProjectCandidateOption[]
  preferredProject: ProjectCandidateOption | null
  nextCursor: string | null
}
type SearchState = Page & {
  status: 'loading' | 'ready' | 'error'
  loadingMore: boolean
  loadMoreError: boolean
  active: number
}

const initialSearchState: SearchState = {
  projects: [],
  preferredProject: null,
  nextCursor: null,
  status: 'loading',
  loadingMore: false,
  loadMoreError: false,
  active: -1,
}

export function ProjectCandidatePicker({
  id,
  ariaLabelledBy,
  ariaDescribedBy,
  invalid,
  disabled,
  purpose,
  userCode,
  value,
  onChange,
  excludedProjectIds = [],
}: {
  id: string
  ariaLabelledBy?: string
  ariaDescribedBy?: string
  invalid?: boolean
  disabled?: boolean
  purpose: ProjectCandidatePurpose
  userCode?: string
  excludedProjectIds?: readonly string[]
  value: ProjectCandidateOption | null
  onChange: (project: ProjectCandidateOption | null) => void
}) {
  const { t, locale } = useT()
  const listId = useId()
  const generation = useRef(0)
  const defaultedScope = useRef<string | null>(null)
  const [query, setQuery] = useState('')
  const [rawSearch, setSearch] = useState(initialSearchState)
  const excludedIds = new Set(excludedProjectIds)
  const availableProjects = rawSearch.projects.filter(
    (project) => !excludedIds.has(project.id),
  )
  const search = {
    ...rawSearch,
    projects: availableProjects,
    active: Math.min(rawSearch.active, availableProjects.length - 1),
  }
  const [mode, setMode] = useState<'compact' | 'search' | null>(null)
  const [preferredProjectId, setPreferredProjectId] = useState<string | null>(
    null,
  )
  const [open, setOpen] = useState(false)
  const [retryVersion, setRetryVersion] = useState(0)
  const { projects, nextCursor, status, loadingMore, loadMoreError, active } =
    search
  const close = () => {
    setOpen(false)
    setSearch((state) => ({ ...state, loadMoreError: false }))
  }

  useFirstPage({ purpose, userCode, query, retryVersion }, generation, {
    onResult: (page) => {
      const next = firstPageState(page)
      setSearch(next)
      if (query) return
      setPreferredProjectId(page.preferredProject?.id ?? null)
      setMode(firstPageMode(page, next.projects))
      const scope = JSON.stringify([purpose, userCode])
      if (defaultedScope.current === scope) return
      defaultedScope.current = scope
      const preferred = page.preferredProject
      if (preferred && !value && !excludedIds.has(preferred.id))
        onChange(preferred)
    },
    onError: () => setSearch((state) => ({ ...state, status: 'error' })),
  })

  const retry = () => {
    generation.current += 1
    setSearch(initialSearchState)
    setMode(query ? 'search' : null)
    setRetryVersion((current) => current + 1)
  }

  const loadMore = () => {
    if (!nextCursor || loadingMore) return
    const current = generation.current
    setSearch((state) => ({
      ...state,
      loadingMore: true,
      loadMoreError: false,
    }))
    void fetchPage({ purpose, userCode, query, cursor: nextCursor })
      .then((page) => {
        if (generation.current !== current) return
        setSearch((state) => {
          const ids = new Set(state.projects.map((project) => project.id))
          return {
            ...state,
            projects: [
              ...state.projects,
              ...page.projects.filter((project) => !ids.has(project.id)),
            ],
            nextCursor: page.nextCursor,
          }
        })
      })
      .catch(() => {
        if (generation.current === current) {
          setSearch((state) => ({ ...state, loadMoreError: true }))
        }
      })
      .finally(() => {
        if (generation.current === current) {
          setSearch((state) => ({ ...state, loadingMore: false }))
        }
      })
  }

  const choose = (project: ProjectCandidateOption) => {
    if (disabled) return
    onChange(project)
    if (mode === 'search') close()
  }

  if (status === 'loading' && mode === null) {
    return (
      <p className="text-muted-foreground text-sm" aria-live="polite">
        {t('projectPicker.loading')}
      </p>
    )
  }

  if (status === 'error' && mode === null) {
    return <PickerError onRetry={retry} />
  }

  if (status === 'ready' && rawSearch.projects.length === 0 && !query) {
    return <EmptyProjects onRetry={retry} />
  }

  if (mode === 'compact') {
    if (projects.length === 0) {
      return (
        <p className="text-muted-foreground text-sm">
          {t('projectPicker.noAdditionalProjects')}
        </p>
      )
    }
    return (
      <CompactProjectList
        id={id}
        ariaLabelledBy={ariaLabelledBy}
        ariaDescribedBy={ariaDescribedBy}
        projects={projects}
        value={value}
        preferredProjectId={preferredProjectId}
        disabled={disabled}
        onChange={choose}
      />
    )
  }

  return (
    <div
      className="flex flex-col gap-[var(--spacing-2)]"
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) close()
      }}
    >
      <Input
        id={id}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        aria-invalid={invalid}
        aria-disabled={disabled}
        readOnly={disabled}
        role="combobox"
        aria-expanded={open}
        aria-controls={listId}
        aria-activedescendant={
          open && status === 'ready' && active >= 0
            ? `${listId}-${active}`
            : undefined
        }
        aria-autocomplete="list"
        placeholder={t('projectPicker.placeholder')}
        value={query}
        onFocus={() => setOpen(!disabled)}
        onChange={(event) => {
          generation.current += 1
          setQuery(event.target.value)
          setSearch(initialSearchState)
          setOpen(true)
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowDown') {
            event.preventDefault()
            setOpen(!disabled)
            if (status === 'ready' && projects.length > 0) {
              setSearch((state) => ({
                ...state,
                active: Math.min(projects.length - 1, active + 1),
              }))
            }
          } else if (event.key === 'ArrowUp') {
            event.preventDefault()
            if (status === 'ready' && projects.length > 0) {
              setSearch((state) => ({
                ...state,
                active: Math.max(0, active - 1),
              }))
            }
          } else if (
            event.key === 'Enter' &&
            open &&
            status === 'ready' &&
            active >= 0 &&
            projects[active]
          ) {
            event.preventDefault()
            choose(projects[active])
          } else if (event.key === 'Escape' && open) {
            event.preventDefault()
            event.stopPropagation()
            close()
          }
        }}
      />
      {value ? (
        <div className="border-border rounded-lg border px-3 py-2">
          <ProjectCandidateLabel
            project={value}
            locale={locale}
            preferred={preferredProjectId === value.id}
          />
        </div>
      ) : null}
      <SearchResults
        open={open}
        listId={listId}
        search={search}
        value={value}
        preferredProjectId={preferredProjectId}
        onChoose={choose}
        onRetry={retry}
        onLoadMore={loadMore}
      />
      <span className="sr-only" aria-live="polite">
        {status === 'ready'
          ? t('projectPicker.count', { count: projects.length })
          : ''}
      </span>
    </div>
  )
}

function SearchResults({
  open,
  listId,
  search,
  value,
  preferredProjectId,
  onChoose,
  onRetry,
  onLoadMore,
}: {
  open: boolean
  listId: string
  search: SearchState
  value: ProjectCandidateOption | null
  preferredProjectId: string | null
  onChoose: (project: ProjectCandidateOption) => void
  onRetry: () => void
  onLoadMore: () => void
}) {
  const { t, locale } = useT()
  const { projects, nextCursor, status, loadingMore, loadMoreError, active } =
    search
  return (
    <>
      {open ? (
        <div
          id={listId}
          role="listbox"
          className="border-border max-h-64 overflow-y-auto rounded-lg border p-1"
        >
          {status === 'loading' ? (
            <p className="text-muted-foreground p-3 text-sm">
              {t('projectPicker.loading')}
            </p>
          ) : status === 'error' ? (
            <PickerError onRetry={onRetry} compact />
          ) : projects.length === 0 ? (
            <p className="text-muted-foreground p-3 text-sm">
              {t('projectPicker.noMatches')}
            </p>
          ) : (
            projects.map((project, index) => (
              <button
                key={project.id}
                id={`${listId}-${index}`}
                type="button"
                role="option"
                aria-selected={value?.id === project.id}
                tabIndex={-1}
                className={cn(
                  'min-h-11 w-full rounded-md px-3 py-2 text-left outline-none',
                  index === active && 'bg-muted',
                )}
                onMouseDown={(event) => event.preventDefault()}
                onClick={() => onChoose(project)}
              >
                <ProjectCandidateLabel
                  project={project}
                  locale={locale}
                  preferred={preferredProjectId === project.id}
                />
              </button>
            ))
          )}
        </div>
      ) : null}
      {open && nextCursor ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={loadingMore}
          onMouseDown={(event) => event.preventDefault()}
          onClick={onLoadMore}
        >
          {loadingMore ? t('projectPicker.loading') : t('projectPicker.more')}
        </Button>
      ) : null}
      {loadMoreError ? (
        <div className="flex items-center gap-[var(--spacing-2)]" role="alert">
          <span className="text-destructive text-sm">
            {t('projectPicker.error')}
          </span>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onLoadMore}
          >
            {t('projectPicker.retry')}
          </Button>
        </div>
      ) : null}
    </>
  )
}

function CompactProjectList({
  id,
  ariaLabelledBy,
  ariaDescribedBy,
  projects,
  value,
  preferredProjectId,
  disabled,
  onChange,
}: {
  id: string
  ariaLabelledBy?: string
  ariaDescribedBy?: string
  projects: ProjectCandidateOption[]
  value: ProjectCandidateOption | null
  preferredProjectId: string | null
  disabled?: boolean
  onChange: (project: ProjectCandidateOption) => void
}) {
  const { t, locale } = useT()
  const buttons = useRef<Array<HTMLButtonElement | null>>([])
  return (
    <div className="flex flex-col gap-[var(--spacing-2)]">
      <div
        id={id}
        role="group"
        tabIndex={-1}
        className="grid gap-[var(--spacing-2)]"
        aria-label={ariaLabelledBy ? undefined : t('projectPicker.listLabel')}
        aria-labelledby={ariaLabelledBy}
        aria-describedby={ariaDescribedBy}
        onFocus={(event) => {
          if (event.target !== event.currentTarget) return
          const selected = projects.findIndex(
            (project) => project.id === value?.id,
          )
          buttons.current[Math.max(0, selected)]?.focus()
        }}
      >
        {projects.map((project, index) => {
          const selected = value?.id === project.id
          return (
            <button
              key={project.id}
              ref={(element) => {
                buttons.current[index] = element
              }}
              type="button"
              aria-pressed={selected}
              aria-disabled={disabled || undefined}
              className={cn(
                'border-border bg-background min-h-11 w-full rounded-lg border px-3 py-2 text-left outline-none',
                'hover:bg-muted focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-3 active:translate-y-px',
                lockedClassName,
                selected && 'border-ring bg-muted',
              )}
              onClick={() => onChange(project)}
              onKeyDown={(event) => {
                const forwards =
                  event.key === 'ArrowDown' || event.key === 'ArrowRight'
                const backwards =
                  event.key === 'ArrowUp' || event.key === 'ArrowLeft'
                let next = index
                if (event.key === 'Home') next = 0
                else if (event.key === 'End') next = projects.length - 1
                else if (forwards) next = (index + 1) % projects.length
                else if (backwards) {
                  next = (index - 1 + projects.length) % projects.length
                } else return
                event.preventDefault()
                buttons.current[next]?.focus()
              }}
            >
              <ProjectCandidateLabel
                project={project}
                locale={locale}
                preferred={preferredProjectId === project.id}
              />
            </button>
          )
        })}
      </div>
      <span className="sr-only" aria-live="polite">
        {t('projectPicker.count', { count: projects.length })}
      </span>
    </div>
  )
}

function ProjectCandidateLabel({
  project,
  locale,
  preferred = false,
}: {
  project: ProjectCandidateOption
  locale: string
  preferred?: boolean
}) {
  const { t } = useT()
  const formatter = useMemo(() => new Intl.DateTimeFormat(locale), [locale])
  return (
    <span className="flex min-w-0 flex-col gap-1">
      <span className="flex min-w-0 flex-wrap items-center gap-1.5">
        <span className="truncate text-sm font-medium">{project.name}</span>
        {preferred ? (
          <span className="text-muted-foreground text-xs font-normal">
            {t('projectPicker.preferred')}
          </span>
        ) : null}
      </span>
      <span className="flex flex-wrap items-center gap-1.5">
        <ProjectScopeChip baseVisibility={project.baseVisibility} />
        <span className="text-muted-foreground text-xs">
          {t('projectPicker.updated', {
            date: formatter.format(new Date(project.updatedAt)),
          })}
        </span>
      </span>
    </span>
  )
}

function PickerError({
  onRetry,
  compact = false,
}: {
  onRetry: () => void
  compact?: boolean
}) {
  const { t } = useT()
  return (
    <div
      role="alert"
      className={cn(
        'flex items-center gap-[var(--spacing-2)]',
        compact ? 'p-2' : 'flex-wrap',
      )}
    >
      <span className="text-destructive text-sm">
        {t('projectPicker.error')}
      </span>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        {t('projectPicker.retry')}
      </Button>
    </div>
  )
}

function EmptyProjects({ onRetry }: { onRetry: () => void }) {
  const { t } = useT()
  return (
    <div className="border-border flex flex-col items-start gap-[var(--spacing-2)] rounded-lg border p-3">
      <p className="text-sm font-medium">{t('projectPicker.emptyTitle')}</p>
      <p className="text-muted-foreground text-sm">
        {t('projectPicker.emptyBody')}
      </p>
      <div className="flex flex-wrap gap-[var(--spacing-2)]">
        <Button asChild type="button" size="sm">
          <a href="/projects?create=1" target="_blank" rel="noreferrer">
            {t('projectPicker.create')}
          </a>
        </Button>
        <Button type="button" variant="outline" size="sm" onClick={onRetry}>
          {t('projectPicker.retry')}
        </Button>
      </div>
    </div>
  )
}

function firstPageState(page: Page): SearchState {
  const projects = prependPreferred(page)
  return {
    ...page,
    projects,
    status: 'ready',
    loadingMore: false,
    loadMoreError: false,
    active: projects.length ? 0 : -1,
  }
}

function firstPageMode(page: Page, projects: ProjectCandidateOption[]) {
  return !page.nextCursor &&
    projects.length <= PROJECT_CANDIDATE_SEARCH_THRESHOLD
    ? 'compact'
    : 'search'
}

function useFirstPage(
  {
    purpose,
    userCode,
    query,
    retryVersion,
  }: {
    purpose: ProjectCandidatePurpose
    userCode?: string
    query: string
    retryVersion: number
  },
  generation: { current: number },
  handlers: { onResult: (page: Page) => void; onError: () => void },
) {
  const key = JSON.stringify([purpose, userCode, query, retryVersion])
  useAdjustOnChange(key, () => {
    generation.current += 1
  })
  useDebouncedRequest(
    key,
    query ? 250 : 0,
    (signal) => fetchPage({ purpose, userCode, query, signal }),
    handlers,
  )
}

function prependPreferred(page: Page): ProjectCandidateOption[] {
  if (!page.preferredProject) return page.projects
  return [
    page.preferredProject,
    ...page.projects.filter(
      (project) => project.id !== page.preferredProject?.id,
    ),
  ]
}

async function fetchPage(input: {
  purpose: ProjectCandidatePurpose
  userCode?: string
  query: string
  cursor?: string
  signal?: AbortSignal
}): Promise<Page> {
  const params = new URLSearchParams({ purpose: input.purpose, q: input.query })
  if (input.userCode) params.set('user_code', input.userCode)
  if (input.cursor) params.set('cursor', input.cursor)
  const response = await fetch(`/api/project-candidates?${params}`, {
    headers: { accept: 'application/json' },
    signal: input.signal,
  })
  if (!response.ok) throw new Error(`project candidates: ${response.status}`)
  return await responseJson<ProjectCandidatesResponse>(response)
}
