import { useState, type MouseEvent } from 'react'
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
import { useT } from '~/hooks/use-t'

interface RemoveConfirmDialogProps {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => Promise<void>
}

export function RemoveConfirmDialog({
  open,
  onOpenChange,
  onConfirm,
}: RemoveConfirmDialogProps) {
  const { t } = useT()
  const [pending, setPending] = useState(false)
  const confirm = async (event: MouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    setPending(true)
    try {
      await onConfirm()
    } finally {
      setPending(false)
    }
  }
  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next)
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t('confirm.remove.title')}</AlertDialogTitle>
          <AlertDialogDescription>
            {t('confirm.remove.body')}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={pending}>
            {t('confirm.cancel')}
          </AlertDialogCancel>
          <AlertDialogAction
            onClick={(event) => void confirm(event)}
            pending={pending}
            pendingLabel={t('confirm.remove.pending')}
            className="bg-destructive hover:bg-destructive/90 text-white"
          >
            {t('confirm.remove.confirm')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
