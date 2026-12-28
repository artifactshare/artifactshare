import { useEffect, useState } from 'react'
import { useFetcher, useRevalidator } from 'react-router'
import { toast } from 'sonner'
import { CheckIcon, FolderDashedIcon, StackIcon } from '@phosphor-icons/react'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '~/components/ui/alert-dialog'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { Button } from '~/components/ui/button'
import { useT } from '~/hooks/use-t'
import { displayTitle } from '~/lib/display-title'
import { cn } from '~/lib/utils'
import { dialogNoteWarnClassName } from '../../a.$id/+components/dialog-note-styles'
import {
  INBOX_VALUE,
  isMoveDestinations,
  moveRequestBody,
} from '../../a.$id/+components/move-shareable-dialog-state'
import { ShareWithProjectField } from '../../a.$id/+components/move-shareable-dialog'
import { projectAudienceBlocker } from '~/lib/move-audience'
import {
  BULK_ACTION_LIMIT,
  type BulkResult,
  type useBulkActions,
} from '../+hooks/use-bulk-actions'
import type { FileRowData } from '~/lib/file-row-data'

type Bulk = ReturnType<typeof useBulkActions>

interface BulkBarProps {
  bulk: Bulk
  files: FileRowData[]
}

export function BulkBar(props: BulkBarProps) {
  if (props.bulk.selected.length === 0) return null
  return <BulkBarContent {...props} />
}

function BulkBarContent({ bulk, files }: BulkBarProps) {
  const { t } = useT()
  const revalidator = useRevalidator()
  const [dialog, setDialog] = useState<'move' | 'remove' | null>(null)
  const overLimit = bulk.selected.length > BULK_ACTION_LIMIT
  const titleOf = (id: string) => {
    const file = files.find((f) => f.id === id)
    return file
      ? displayTitle({
          titleOverride: file.titleOverride,
          derivedTitle: file.derivedTitle,
          name: file.fileName,
        })
      : id
  }
  const reportResult = (
    key: 'bulk.movedResult' | 'bulk.removedResult',
    result: BulkResult,
  ) => {
    const total = result.succeeded.length + result.failed.length
    const message = t(key, {
      total: String(total),
      ok: String(result.succeeded.length),
    })
    if (result.failed.length === 0) {
      toast.success(message)
    } else {
      toast.error(
        `${message} ${t('bulk.failedFiles', {
          names: result.failed.slice(0, 3).map(titleOf).join(', '),
        })}`,
      )
    }
    revalidator.revalidate()
  }
  return (
    <>
      <div className="content-narrow:hidden bg-popover text-popover-foreground ring-foreground/10 left-nav:left-(--app-content-center) fixed bottom-6 left-1/2 z-40 flex -translate-x-1/2 items-center gap-3 rounded-full px-4 py-2 text-sm shadow-md ring-1">
        <span className="font-medium">
          {t('bulk.selected', { n: String(bulk.selected.length) })}
        </span>
        {overLimit ? (
          <span className="text-destructive">{t('bulk.limit')}</span>
        ) : null}
        <span className="bg-border h-4 w-px" />
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={bulk.busy || overLimit}
          onClick={() => setDialog('move')}
        >
          {t('vw.move')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="text-destructive hover:text-destructive"
          disabled={bulk.busy || overLimit}
          onClick={() => setDialog('remove')}
        >
          {t('menu.remove')}
        </Button>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          disabled={bulk.busy}
          onClick={bulk.clear}
        >
          {t('confirm.cancel')}
        </Button>
      </div>
      {dialog === 'move' ? (
        <BulkMoveDialog
          bulk={bulk}
          files={files}

          onOpenChange={(open) => {
            if (!open) setDialog(null)
          }}
          onDone={(result) => {
            setDialog(null)
            reportResult('bulk.movedResult', result)
          }}
        />
      ) : null}
      {dialog === 'remove' ? (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open && !bulk.busy) setDialog(null)
          }}
        >
          <AlertDialogContent>
            <AlertDialogHeader>
              <AlertDialogTitle>
                {t('bulk.removeTitle', { n: String(bulk.selected.length) })}
              </AlertDialogTitle>
              <AlertDialogDescription>
                {t('bulk.removeBody')}
              </AlertDialogDescription>
            </AlertDialogHeader>
            <AlertDialogFooter>
              <AlertDialogCancel disabled={bulk.busy}>
                {t('confirm.cancel')}
              </AlertDialogCancel>
              <AlertDialogAction
                className="bg-destructive hover:bg-destructive/90 text-white"
                pending={bulk.busy}
                pendingLabel={t('bulk.removing', progressVars(bulk))}
                onClick={(event) => {
                  event.preventDefault()
                  void bulk
                    .run(
                      bulk.selected,
                      (id) =>
                        fetch(`/api/shareables/${id}`, { method: 'DELETE' }),
                      { notFoundIsSuccess: true },
                    )
                    .then((result) => {
                      setDialog(null)
                      reportResult('bulk.removedResult', result)
                    })
                }}
              >
                {t('confirm.remove.confirm')}
              </AlertDialogAction>
            </AlertDialogFooter>
          </AlertDialogContent>
        </AlertDialog>
      ) : null}
    </>
  )
}

function BulkMoveDialog({
  bulk,
  files,
  onOpenChange,
  onDone,
}: {
  bulk: Bulk
  files: FileRowData[]
  onOpenChange: (open: boolean) => void
  onDone: (result: BulkResult) => void
}) {
  const { t } = useT()
  const destinationsFetcher = useFetcher()
  const load = destinationsFetcher.load
  const [selected, setSelected] = useState<string | null>(null)
  const [shareWithProject, setShareWithProject] = useState(true)
  const firstId = bulk.selected[0]
  useEffect(() => {
    if (!firstId) return
    void load(`/api/shareables/${encodeURIComponent(firstId)}/move`)
  }, [firstId, load])
  const destinations = isMoveDestinations(destinationsFetcher.data)
    ? destinationsFetcher.data
    : null
  const homeLabel = t('move.inbox')
  const containerKeys = new Set(
    bulk.selected.map((id) => {
      const file = files.find((f) => f.id === id)
      return file?.projectId ?? INBOX_VALUE
    }),
  )
  const uniformContainer = containerKeys.size === 1
  const selectedProject = destinations?.projects.find(
    (project) => project.containerId === selected,
  )
  const externalCount = selectedProject?.externalCount ?? 0
  const selectedIds = new Set(bulk.selected)
  const moving = files.filter(
    (file) => selectedIds.has(file.id) && file.projectId !== selected,
  )
  const movesPrivateFile = moving.some((file) => file.visibility === 'private')
  const sharedOutside = moving.filter(
    (file) => file.visibility === 'project',
  ).length
  const offersProjectShare =
    selectedProject !== undefined &&
    projectAudienceBlocker(selectedProject) === null &&
    movesPrivateFile
  const submit = async () => {
    if (!selected) return
    const result = await bulk.run(bulk.selected, (id) =>
      fetch(`/api/shareables/${encodeURIComponent(id)}/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(
          moveRequestBody(selected, !(offersProjectShare && shareWithProject)),
        ),
      }),
    )
    onDone(result)
  }
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!bulk.busy) onOpenChange(open)
      }}
    >
      <DialogContent aria-modal="true" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('move.title')}</DialogTitle>
        </DialogHeader>
        {destinations ? (
          <div
            role="radiogroup"
            aria-label={t('move.title')}
            className="flex max-h-72 flex-col gap-1 overflow-y-auto"
          >
            {destinations.inbox !== null ? (
              <BulkMoveOption
                icon={<FolderDashedIcon size={16} aria-hidden="true" />}
                label={homeLabel}
                selected={selected === INBOX_VALUE}
                disabled={uniformContainer && destinations.inbox.isCurrent}
                onSelect={() => setSelected(INBOX_VALUE)}
              />
            ) : null}
            {destinations.projects.map((project) => (
              <BulkMoveOption
                key={project.containerId}
                icon={
                  <StackIcon
                    size={16}
                    className="text-link"
                    aria-hidden="true"
                  />
                }
                label={project.name}
                selected={selected === project.containerId}
                disabled={uniformContainer && project.isCurrent}
                onSelect={() => setSelected(project.containerId)}
              />
            ))}
          </div>
        ) : null}
        {offersProjectShare ? (
          <ShareWithProjectField
            checked={shareWithProject}
            onCheckedChange={setShareWithProject}
          />
        ) : null}
        {externalCount > 0 && sharedOutside > 0 ? (
          <p className={dialogNoteWarnClassName}>
            {t('bulk.audienceWarn', {
              n: sharedOutside,
              total: bulk.selected.length,
              external: externalCount,
            })}
          </p>
        ) : null}
        {externalCount > 0 && movesPrivateFile ? (
          <p className="text-muted-foreground">{t('bulk.audienceKept')}</p>
        ) : null}
        <DialogFooter>
          <Button
            type="button"
            variant="outline"
            disabled={bulk.busy}
            onClick={() => onOpenChange(false)}
          >
            {t('confirm.cancel')}
          </Button>
          <Button
            type="button"
            disabled={!selected}
            pending={bulk.busy}
            pendingLabel={t('bulk.moving', progressVars(bulk))}
            onClick={() => void submit()}
          >
            {t('move.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}

function BulkMoveOption({
  icon,
  label,
  selected,
  disabled = false,
  onSelect,
}: {
  icon: React.ReactNode
  label: string
  selected: boolean
  disabled?: boolean
  onSelect: () => void
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      disabled={disabled}
      onClick={onSelect}
      className={cn(
        'hover:bg-accent flex cursor-pointer items-center gap-2 rounded-[var(--r-sm)] border-0 bg-transparent px-2 py-1.5 text-left text-sm',
        selected && 'bg-accent',
        disabled &&
          'text-muted-foreground cursor-default opacity-60 hover:bg-transparent',
      )}
    >
      {icon}
      <span className="min-w-0 flex-1 truncate">{label}</span>
      {selected ? <CheckIcon size={16} aria-hidden="true" /> : null}
    </button>
  )
}

function progressVars(bulk: Bulk) {
  return {
    done: String(bulk.progress?.done ?? 0),
    total: String(bulk.progress?.total ?? bulk.selected.length),
  }
}
