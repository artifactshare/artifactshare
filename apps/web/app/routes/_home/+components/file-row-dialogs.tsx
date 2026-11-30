import { useEffect, useState } from 'react'
import { useFetcher, useRevalidator } from 'react-router'
import { toast } from 'sonner'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '~/components/ui/dialog'
import { Button } from '~/components/ui/button'
import { Input } from '~/components/ui/input'
import { useT } from '~/hooks/use-t'
import { displayTitle } from '~/lib/display-title'
import type {
  EditableVisibility,
  ProjectBaseVisibility,
  Visibility,
} from '~/lib/shareable-types'
import type { GrantEntry } from '~/services/shareable-sharing.server'
import { MoveShareableDialog } from '../../a.$id/+components/move-shareable-dialog'
import { RemoveConfirmDialog } from '../../a.$id/+components/remove-confirm-dialog'
import { VisibilityDialog } from '../../a.$id/+components/visibility-dialog'
import type { FileRowData } from '~/lib/file-row-data'

export type FileRowAction = 'rename' | 'move' | 'visibility' | 'remove'

export interface ActiveFileAction {
  action: FileRowAction
  file: FileRowData
}

export function useFileRowActions() {
  const [active, setActive] = useState<ActiveFileAction | null>(null)
  return {
    active,
    open: (action: FileRowAction, file: FileRowData) =>
      setActive({ action, file }),
    close: () => setActive(null),
  }
}

interface SharingContext {
  visibility: Visibility
  availableVisibilities: EditableVisibility[]
  grants: GrantEntry[]
  workspaceHd: string | null
  projectBaseVisibility: ProjectBaseVisibility | null
  linkSharingAvailable: boolean
  linkExpiresAt: string | null
  linkExpiryDefaultDays: number | null
  linkExpiryMaxDays: number | null
  linkExpired: boolean
  linkSuspended?: boolean
}

export function FileRowDialogs({
  active,
  onClose,
}: {
  active: ActiveFileAction | null
  onClose: () => void
}) {
  const [retainedVisibility, setRetainedVisibility] =
    useState<ActiveFileAction | null>(null)
  const displayed = active ?? retainedVisibility
  if (!displayed) return null
  const { action, file } = displayed
  const handleOpenChange = (open: boolean) => {
    if (!open) {
      setRetainedVisibility((current) =>
        current &&
        (current.action !== displayed.action ||
          current.file.id !== displayed.file.id)
          ? null
          : current,
      )
      onClose()
    }
  }
  if (action === 'rename') {
    return <RenameDialog file={file} onOpenChange={handleOpenChange} />
  }
  if (action === 'move') {
    return <ListMoveDialog file={file} onOpenChange={handleOpenChange} />
  }
  if (action === 'visibility') {
    return (
      <ListVisibilityDialog
        key={file.id}
        file={file}
        open={active === displayed}
        onOpenChange={handleOpenChange}
        onSavingChange={(saving) =>
          setRetainedVisibility((current) => {
            if (saving) return displayed
            return current === displayed ? null : current
          })
        }
      />
    )
  }
  return <ListRemoveDialog file={file} onOpenChange={handleOpenChange} />
}

function RenameDialog({
  file,
  onOpenChange,
}: {
  file: FileRowData
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useT()
  const revalidator = useRevalidator()
  const [value, setValue] = useState(
    file.titleOverride ?? file.derivedTitle ?? '',
  )
  const [submitting, setSubmitting] = useState(false)
  const submit = async () => {
    setSubmitting(true)
    try {
      const trimmed = value.trim()
      const response = await fetch(`/api/shareables/${file.id}`, {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          titleOverride: trimmed === '' ? null : trimmed,
        }),
      })
      if (!response.ok) {
        toast.error(t('toast.renameFailed'))
        return
      }
      revalidator.revalidate()
      onOpenChange(false)
    } finally {
      setSubmitting(false)
    }
  }
  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent aria-modal="true" className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('menu.rename')}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault()
            void submit()
          }}
        >
          <Input
            autoFocus
            value={value}
            onChange={(event) => setValue(event.target.value)}
            placeholder={t('vw.titleEditPlaceholder')}
            aria-label={t('vw.editTitleInputLabel')}
          />
          <DialogFooter className="mt-4">
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              {t('confirm.cancel')}
            </Button>
            <Button type="submit" disabled={submitting}>
              {t('visibilityDialog.save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ListMoveDialog({
  file,
  onOpenChange,
}: {
  file: FileRowData
  onOpenChange: (open: boolean) => void
}) {
  const revalidator = useRevalidator()
  return (
    <MoveShareableDialog
      open
      onOpenChange={onOpenChange}
      shareableId={file.id}
      shareableTitle={displayTitle({
        name: file.fileName,
        derivedTitle: file.derivedTitle,
        titleOverride: file.titleOverride,
      })}
      homeOwnerName={file.ownerName ?? file.ownerEmail ?? ''}
      isProjectAudience={file.visibility === 'project'}
      onMoved={() => revalidator.revalidate()}
    />
  )
}

function ListVisibilityDialog({
  file,
  open,
  onOpenChange,
  onSavingChange,
}: {
  file: FileRowData
  open: boolean
  onOpenChange: (open: boolean) => void
  onSavingChange: (saving: boolean) => void
}) {
  const { t } = useT()
  const contextFetcher = useFetcher<SharingContext>()
  const load = contextFetcher.load
  const fetcherState = contextFetcher.state
  const fetcherData = contextFetcher.data
  const endpoint = `/api/artifacts/${encodeURIComponent(file.id)}/sharing-context`
  const [started, setStarted] = useState(false)
  useEffect(() => {
    void load(endpoint)
  }, [endpoint, load])
  if (fetcherState === 'loading' && !started) setStarted(true)
  const failed = started && fetcherState === 'idle' && fetcherData == null
  if (failed) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent aria-modal="true" className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t('vw.changeVisibility')}</DialogTitle>
          </DialogHeader>
          <p className="text-muted-foreground text-sm">
            {t('toast.sharingContextFailed')}
          </p>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              {t('confirm.cancel')}
            </Button>
            <Button
              type="button"
              onClick={() => {
                setStarted(false)
                void load(endpoint)
              }}
            >
              {t('dialog.retry')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }
  const context = fetcherData ?? null
  if (!context) return null
  return (
    <VisibilityDialog
      open={open}
      onOpenChange={onOpenChange}
      onSavingChange={onSavingChange}
      shareableId={file.id}
      currentVisibility={context.visibility}
      availableVisibilities={context.availableVisibilities}
      workspaceHd={context.workspaceHd}
      projectBaseVisibility={context.projectBaseVisibility}
      owner={{
        id: file.ownerId,
        email: file.ownerEmail,
        name: file.ownerName,
        image: file.ownerImage,
        initial: file.ownerInitial,
      }}
      grants={context.grants}
      linkSharingAvailable={context.linkSharingAvailable}
      linkExpiresAt={context.linkExpiresAt}
      linkExpiryDefaultDays={context.linkExpiryDefaultDays}
      linkExpiryMaxDays={context.linkExpiryMaxDays}
      linkExpired={context.linkExpired}
      linkSuspended={context.linkSuspended ?? false}
    />
  )
}

function ListRemoveDialog({
  file,
  onOpenChange,
}: {
  file: FileRowData
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useT()
  const revalidator = useRevalidator()
  return (
    <RemoveConfirmDialog
      open
      onOpenChange={onOpenChange}
      onConfirm={() => {
        void (async () => {
          const response = await fetch(`/api/shareables/${file.id}`, {
            method: 'DELETE',
          })
          if (!response.ok) {
            toast.error(t('toast.removeFailed'))
            return
          }
          toast(t('toast.removed'))
          revalidator.revalidate()
        })()
        onOpenChange(false)
      }}
    />
  )
}
