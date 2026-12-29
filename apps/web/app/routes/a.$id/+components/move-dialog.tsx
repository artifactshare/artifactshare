import { useEffect, useEffectEvent, useReducer, useRef } from 'react'
import {
  CheckIcon,
  FileTextIcon,
  FilesIcon,
  FolderDashedIcon,
  MagnifyingGlassIcon,
  StackIcon,
} from '@phosphor-icons/react'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@artifactshare/ui/dialog'
import { Button } from '@artifactshare/ui/button'
import { Checkbox } from '@artifactshare/ui/checkbox'
import { Label } from '@artifactshare/ui/label'
import { Inline } from '~/components/layout/inline'
import { Stack } from '~/components/layout/stack'
import { useT } from '~/hooks/use-t'
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
} from '@artifactshare/ui/input-group'
import type {
  MoveAudienceChanges,
  MoveAudiencePreview,
} from '~/lib/move-audience-delta'
import { responseJson } from '~/lib/response-json'
import { MoveAudienceSummary } from './move-audience-summary'
import {
  INBOX_VALUE,
  createMoveShareableDialogState,
  getEffectiveMoveSelection,
  getFilteredMoveProjects,
  getSelectableMoveValues,
  isMoveAudiencePreview,
  isMoveDestinations,
  type MoveDestinations,
  moveAudienceUrl,
  moveRequestBody,
  moveShareableDialogReducer,
  withoutCurrentPlace,
} from './move-shareable-dialog-state'

interface MoveDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  files: { id: string; title: string }[]
  mixedPlaces?: boolean
  pending: boolean
  pendingLabel: string
  onMove: (
    destination: string,
    request: ReturnType<typeof moveRequestBody>,
    changes: MoveAudienceChanges,
  ) => void
}

function useMoveDialog({
  open,
  files,
  mixedPlaces,
}: Pick<MoveDialogProps, 'open' | 'files'> & { mixedPlaces: boolean }) {
  const [state, dispatch] = useReducer(
    moveShareableDialogReducer,
    null,
    createMoveShareableDialogState,
  )
  const firstId = files[0]?.id ?? ''

  const loadDestinations = async () => {
    dispatch({ type: 'opened' })
    const loaded = await fetchJson(
      `/api/shareables/${encodeURIComponent(firstId)}/move`,
    )
    dispatch(
      isMoveDestinations(loaded)
        ? {
            type: 'loaded',
            destinations: mixedPlaces ? withoutCurrentPlace(loaded) : loaded,
          }
        : { type: 'load-failed' },
    )
  }
  const loadWhenOpened = useEffectEvent(loadDestinations)

  useEffect(() => {
    if (open) void loadWhenOpened()
  }, [open, firstId])

  const checkAudience = async (destination: string) => {
    dispatch({
      type: 'set-audience',
      destination,
      audience:
        state.audiences[destination] === 'failed' ? 'retrying' : 'checking',
    })
    const ids = files.map(({ id }) => id)
    const checked = await fetchJson<MoveAudiencePreview>(
      moveAudienceUrl(ids, destination),
    )
    dispatch({
      type: 'set-audience',
      destination,
      audience: checked ?? 'failed',
    })
  }

  const select = (value: string) => {
    dispatch({ type: 'select', value })
    if (!isMoveAudiencePreview(state.audiences[value]))
      void checkAudience(value)
  }

  return { state, dispatch, loadDestinations, checkAudience, select }
}

export function MoveDialog({
  open,
  onOpenChange,
  files,
  mixedPlaces = false,
  pending,
  pendingLabel,
  onMove,
}: MoveDialogProps) {
  const { t } = useT()
  const { state, dispatch, loadDestinations, checkAudience, select } =
    useMoveDialog({ open, files, mixedPlaces })
  const { destinations, query, selected, shareWithProject } = state
  const filteredProjects = getFilteredMoveProjects(destinations, query)
  const destination = getEffectiveMoveSelection(
    selected,
    destinations,
    filteredProjects,
  )
  const audience = destination ? state.audiences[destination] : undefined
  const preview = isMoveAudiencePreview(audience) ? audience : null
  const offersProjectShare = preview?.share != null
  const sharesWithProject = offersProjectShare && shareWithProject

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next)
      }}
    >
      <DialogContent
        closeLabel={t('common.close')}
        aria-modal="true"
        closeDisabled={pending}
        className="top-4 flex max-h-(--height-move-dialog) translate-y-0 flex-col sm:top-(--spacing-move-dialog-top) sm:max-h-(--height-move-dialog-wide) sm:max-w-md"
      >
        <DialogHeader>
          <DialogTitle>{t('move.title')}</DialogTitle>
        </DialogHeader>

        <div className="-mx-4 flex min-h-0 flex-col gap-4 overflow-y-auto px-4 [&>*]:shrink-0">
          <MovingFiles
            files={files}
            place={
              mixedPlaces
                ? t('move.currentMixed')
                : currentMoveName(destinations, t('move.inbox'))
            }
          />

          <MoveDestinationOptions
            destinations={destinations}
            query={query}
            loadFailed={state.loadFailed}
            selected={selected}
            filteredProjects={filteredProjects}
            onQueryChange={(value) => dispatch({ type: 'set-query', value })}
            onSelect={select}
            onRetry={() => void loadDestinations()}
          />

          {offersProjectShare ? (
            <ShareWithProjectField
              label={t(
                files.length > 1
                  ? 'move.shareWithProjectFiles'
                  : 'move.shareWithProject',
              )}
              checked={shareWithProject}
              onCheckedChange={(value) =>
                dispatch({ type: 'set-share-with-project', value })
              }
            />
          ) : null}

          <MoveAudienceSummary
            destination={destination}
            audience={audience}
            shareWithProject={sharesWithProject}
            fileCount={files.length}
            onRetry={() => {
              if (destination) void checkAudience(destination)
            }}
          />
        </div>

        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="max-sm:min-h-11"
            onClick={() => onOpenChange(false)}
            disabled={pending}
          >
            {t('move.cancel')}
          </Button>
          <Button
            type="button"
            size="sm"
            className="max-sm:min-h-11"
            disabled={!preview || preview.alreadyThere === files.length}
            pending={pending}
            pendingLabel={pendingLabel}
            onClick={() => {
              if (!destination || !preview) return
              onMove(
                destination,
                moveRequestBody(destination, !sharesWithProject),
                (sharesWithProject && preview.share) || preview.keep,
              )
            }}
          >
            {t('move.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function MovingFiles({
  files,
  place,
}: {
  files: MoveDialogProps['files']
  place: string | null
}) {
  const { t, tPlural } = useT()
  const several = files.length > 1
  const FileIcon = several ? FilesIcon : FileTextIcon
  return (
    <div className="bg-muted/40 flex min-w-0 items-center gap-2.5 rounded-md border p-2.5">
      <FileIcon
        className="text-muted-foreground size-5 shrink-0"
        aria-hidden="true"
      />
      <div className="min-w-0 flex-1">
        <div className="truncate text-sm font-medium">
          {several ? tPlural('move.fileCount', files.length) : files[0]?.title}
        </div>
        {several ? (
          <div className="text-muted-foreground truncate text-xs">
            {files.map(({ title }) => title).join(t('move.separator'))}
          </div>
        ) : null}
        {place ? (
          <div className="text-muted-foreground truncate text-xs">
            {t('move.current')}: {place}
          </div>
        ) : null}
      </div>
    </div>
  )
}

async function fetchJson<T>(url: string): Promise<T | null> {
  try {
    const response = await fetch(url)
    return response.ok ? await responseJson<T>(response) : null
  } catch {
    return null
  }
}

function ShareWithProjectField({
  label,
  checked,
  onCheckedChange,
}: {
  label: string
  checked: boolean
  onCheckedChange: (checked: boolean) => void
}) {
  const { t } = useT()
  return (
    <Label
      htmlFor="move-share-with-project"
      className="border-divider cursor-pointer rounded-[var(--r-md)] border p-[var(--spacing-2)] font-normal"
    >
      <Inline gap="2" align="start">
        <Checkbox
          id="move-share-with-project"
          checked={checked}
          onCheckedChange={(value) => onCheckedChange(value === true)}
          className="mt-0.5"
        />
        <Stack gap="0.5">
          <span className="text-foreground text-sm">{label}</span>
          <small className="text-muted-foreground text-xs">
            {t('move.shareWithProjectSub')}
          </small>
        </Stack>
      </Inline>
    </Label>
  )
}

function MoveDestinationsLoadFailure({ onRetry }: { onRetry: () => void }) {
  const { t } = useT()
  return (
    <div
      className="flex flex-col items-center gap-2 px-2 py-7 text-center"
      role="alert"
    >
      <p className="text-destructive">{t('move.loadFailed')}</p>
      <Button type="button" variant="outline" size="sm" onClick={onRetry}>
        {t('move.retry')}
      </Button>
    </div>
  )
}

function NoMoveDestinations() {
  const { t } = useT()
  return (
    <p
      className="text-muted-foreground px-2 py-7 text-center text-sm"
      role="status"
    >
      {t('move.noDestinations')}
    </p>
  )
}

interface DestinationRowProps {
  icon: React.ReactNode
  name: string
  hint: string
  isCurrent: boolean
  isSelected: boolean
  onSelect: () => void
  tabIndex?: number
  buttonRef?: (el: HTMLButtonElement | null) => void
  onKeyDown?: (event: React.KeyboardEvent<HTMLButtonElement>) => void
}

function DestinationRow({
  icon,
  name,
  hint,
  isCurrent,
  isSelected,
  onSelect,
  tabIndex,
  buttonRef,
  onKeyDown,
}: DestinationRowProps) {
  const { t } = useT()
  return (
    <button
      ref={buttonRef}
      type="button"
      role="radio"
      aria-checked={isSelected}
      disabled={isCurrent}
      tabIndex={tabIndex}
      onClick={onSelect}
      onKeyDown={onKeyDown}
      className={`flex w-full items-center gap-2.5 rounded-md border p-2 text-left ${
        isSelected
          ? 'border-link bg-link-soft'
          : 'hover:bg-muted/60 border-transparent'
      } ${isCurrent ? 'cursor-default' : ''}`}
    >
      <span
        className={`grid size-8 shrink-0 place-items-center rounded-md ${
          isSelected
            ? 'bg-link-soft text-link'
            : 'bg-muted text-muted-foreground'
        }`}
      >
        {icon}
      </span>
      <span className="min-w-0 flex-1">
        <span
          className={`block truncate text-sm font-medium ${
            isCurrent ? 'text-muted-foreground' : ''
          }`}
        >
          {name}
        </span>
        <span className="text-muted-foreground block truncate text-xs">
          {hint}
        </span>
      </span>
      {isCurrent ? (
        <span className="text-muted-foreground shrink-0 rounded-full border px-2 py-0.5 text-xs font-semibold">
          {t('move.current')}
        </span>
      ) : isSelected ? (
        <CheckIcon className="text-link size-4.5 shrink-0" aria-hidden="true" />
      ) : null}
    </button>
  )
}

function MoveDestinationOptions({
  destinations,
  query,
  loadFailed,
  selected,
  filteredProjects,
  onQueryChange,
  onSelect,
  onRetry,
}: {
  destinations: MoveDestinations | null
  query: string
  loadFailed: boolean
  selected: string | null
  filteredProjects: MoveDestinations['projects']
  onQueryChange: (value: string) => void
  onSelect: (value: string) => void
  onRetry: () => void
}) {
  const { t, tPlural } = useT()
  const radioRefs = useRef<Record<string, HTMLButtonElement | null>>({})
  const selectableValues = getSelectableMoveValues(
    destinations,
    filteredProjects,
  )
  const rovingValue =
    selected && selectableValues.includes(selected)
      ? selected
      : (selectableValues[0] ?? null)

  const handleRadioKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    value: string,
  ) => {
    const isPrev = event.key === 'ArrowUp' || event.key === 'ArrowLeft'
    const isNext = event.key === 'ArrowDown' || event.key === 'ArrowRight'
    if (!isPrev && !isNext) return
    event.preventDefault()
    const index = selectableValues.indexOf(value)
    if (index < 0) return
    const len = selectableValues.length
    const nextIndex = isNext ? (index + 1) % len : (index - 1 + len) % len
    const nextValue = selectableValues[nextIndex]
    if (!nextValue) return
    onSelect(nextValue)
    radioRefs.current[nextValue]?.focus()
  }

  const rovingProps = (value: string) => ({
    tabIndex: rovingValue === value ? 0 : -1,
    buttonRef: (el: HTMLButtonElement | null) => {
      radioRefs.current[value] = el
    },
    onKeyDown: (event: React.KeyboardEvent<HTMLButtonElement>) =>
      handleRadioKeyDown(event, value),
  })

  if (loadFailed) return <MoveDestinationsLoadFailure onRetry={onRetry} />
  if (!destinations)
    return (
      <p
        className="text-muted-foreground grid h-40 place-items-center"
        role="status"
      >
        {t('move.loading')}
      </p>
    )
  return (
    <>
      {destinations.projects.length > 0 ? (
        <InputGroup>
          <InputGroupAddon>
            <MagnifyingGlassIcon aria-hidden="true" />
          </InputGroupAddon>
          <InputGroupInput
            type="search"
            value={query}
            onChange={(e) => onQueryChange(e.currentTarget.value)}
            placeholder={t('move.search')}
            aria-label={t('move.search')}
          />
        </InputGroup>
      ) : null}

      <div
        role="radiogroup"
        aria-label={t('move.destinations')}
        className="-mx-1 max-h-(--height-move-list) overflow-y-auto px-1 sm:max-h-(--height-move-list-wide)"
      >
        {destinations.inbox !== null ? (
          <DestinationRow
            {...rovingProps(INBOX_VALUE)}
            icon={<FolderDashedIcon className="size-4" aria-hidden="true" />}
            name={t('move.inbox')}
            hint={t('move.inboxHint')}
            isCurrent={destinations.inbox.isCurrent}
            isSelected={selected === INBOX_VALUE}
            onSelect={() => onSelect(INBOX_VALUE)}
          />
        ) : null}
        {filteredProjects.map((p) => (
          <DestinationRow
            {...rovingProps(p.containerId)}
            key={p.containerId}
            icon={<StackIcon size={16} aria-hidden="true" />}
            name={p.name}
            hint={tPlural('move.fileCount', p.fileCount)}
            isCurrent={p.isCurrent}
            isSelected={selected === p.containerId}
            onSelect={() => onSelect(p.containerId)}
          />
        ))}
        {query.trim() && filteredProjects.length === 0 ? (
          <p className="text-muted-foreground px-2 py-7 text-center text-sm">
            {t('move.noHits')}
          </p>
        ) : null}
      </div>
      {!query.trim() && selectableValues.length === 0 ? (
        <NoMoveDestinations />
      ) : null}
    </>
  )
}

function currentMoveName(
  destinations: MoveDestinations | null,
  homeLabel: string,
) {
  return destinations
    ? destinations.inbox?.isCurrent
      ? homeLabel
      : (destinations.projects.find((p) => p.isCurrent)?.name ?? null)
    : null
}
