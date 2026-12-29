import { useState } from 'react'
import { useRevalidator } from 'react-router'
import { toast } from 'sonner'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@artifactshare/ui/alert-dialog'
import { Button } from '@artifactshare/ui/button'
import { useT } from '~/hooks/use-t'
import { displayTitle } from '~/lib/display-title'
import { BULK_ACTION_LIMIT } from '~/lib/bulk-action-limit'
import { MoveDialog } from '../../a.$id/+components/move-dialog'
import type { BulkResult, useBulkActions } from '../+hooks/use-bulk-actions'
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
  const selectedIds = new Set(bulk.selected)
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
        <MoveDialog
          open
          onOpenChange={(open) => {
            if (!open) setDialog(null)
          }}
          files={bulk.selected.map((id) => ({ id, title: titleOf(id) }))}
          mixedPlaces={
            new Set(
              files
                .filter((file) => selectedIds.has(file.id))
                .map((file) => file.projectId ?? null),
            ).size > 1
          }
          pending={bulk.busy}
          pendingLabel={t('bulk.moving', progressVars(bulk))}
          onMove={(_destination, request) => {
            void bulk
              .run(bulk.selected, (id) =>
                fetch(`/api/shareables/${encodeURIComponent(id)}/move`, {
                  method: 'POST',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify(request),
                }),
              )
              .then((result) => {
                setDialog(null)
                reportResult('bulk.movedResult', result)
              })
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

function progressVars(bulk: Bulk) {
  return {
    done: String(bulk.progress?.done ?? 0),
    total: String(bulk.progress?.total ?? bulk.selected.length),
  }
}
