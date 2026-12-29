import { useLayoutEffect, useRef, type ReactNode } from 'react'
import {
  AlertDialog,
  AlertDialogTrigger,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@artifactshare/ui/alert-dialog'
import { useT } from '~/hooks/use-t'

export function ConfirmActionDialog({
  open,
  onOpenChange,
  onConfirm,
  title,
  contentClassName,
  description,
  action,
  pending,
  pendingLabel,
  trigger,
  destructive = false,
  dismissLabel,
  result,
  awaitResult = false,
  returnFocusId,
  fallbackFocusId,
  afterCloseFocus,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: () => void
  title: string
  contentClassName?: string
  description: ReactNode
  action: string | null
  pendingLabel?: string
  pending: boolean
  destructive?: boolean
  dismissLabel?: string
  result?: ReactNode
  awaitResult?: boolean
  returnFocusId?: string
  fallbackFocusId?: string
  afterCloseFocus?: () => void
  trigger?: ReactNode
}) {
  const { t } = useT()
  const dismissRef = useRef<HTMLButtonElement>(null)
  useLayoutEffect(() => {
    if (open && action === null) dismissRef.current?.focus()
  }, [open, action])

  return (
    <AlertDialog
      open={open}
      onOpenChange={(next) => {
        if (!pending) onOpenChange(next)
      }}
    >
      {trigger ? (
        <AlertDialogTrigger asChild>{trigger}</AlertDialogTrigger>
      ) : null}
      <AlertDialogContent
        size="sm"
        className={contentClassName}
        onCloseAutoFocus={(event) => {
          if (!returnFocusId) return
          const focused = document.activeElement
          const claimedElsewhere =
            focused !== null &&
            focused !== document.body &&
            event.currentTarget instanceof Node &&
            !event.currentTarget.contains(focused)
          const focusTarget = claimedElsewhere
            ? null
            : (document.getElementById(returnFocusId) ??
              (fallbackFocusId
                ? document.getElementById(fallbackFocusId)
                : null))
          if (claimedElsewhere || focusTarget) event.preventDefault()
          focusTarget?.focus()
          afterCloseFocus?.()
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {result}
        <AlertDialogFooter>
          <AlertDialogCancel ref={dismissRef} disabled={pending}>
            {dismissLabel ?? t('confirm.cancel')}
          </AlertDialogCancel>
          {action !== null && (
            <AlertDialogAction
              aria-busy={pending}
              variant={destructive ? 'destructive' : 'default'}
              disabled={pending}
              onClick={(event) => {
                if (awaitResult) event.preventDefault()
                if (!pending) onConfirm()
              }}
            >
              {pending ? (pendingLabel ?? t('confirm.pending')) : action}
            </AlertDialogAction>
          )}
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
