import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@artifactshare/ui/alert-dialog'
import { type ReactNode, useRef, useState } from 'react'

import { ErrorNote, Hint } from './parts'
import { t } from './i18n/text.ts'

export function Confirm({
  children,
  hint,
  title,
  details,
  fields,
  action,
  isDestructive,
  failure,
  run,
  onClose,
  focusAfter,
}: {
  children?: ReactNode
  hint?: string
  title: string
  details: ReactNode
  fields?: ReactNode
  action: string
  isDestructive?: boolean
  failure?: string
  run: () => Promise<void>
  onClose?: () => void
  focusAfter?: () => void
}) {
  const [open, setOpen] = useState(children === undefined)
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle')
  const isDone = useRef(false)
  const show = (next: boolean) => {
    setOpen(next)
    if (next) setState('idle')
    else onClose?.()
  }
  const confirm = async () => {
    setState('busy')
    try {
      await run()
      isDone.current = true
      show(false)
    } catch (e) {
      console.error(e)
      setState('failed')
    }
  }
  const trigger = children && (
    <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
  )
  return (
    <AlertDialog open={open} onOpenChange={show}>
      {hint ? <Hint label={hint}>{trigger}</Hint> : trigger}
      <AlertDialogContent
        className="data-[size=default]:sm:max-w-md"
        onCloseAutoFocus={(e) => {
          if (!focusAfter || (children && !isDone.current)) return
          e.preventDefault()
          focusAfter()
        }}
      >
        <AlertDialogHeader className="place-items-start text-left">
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="flex flex-col gap-2">{details}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {fields}
        {state === 'failed' && failure && <ErrorNote>{failure}</ErrorNote>}
        <AlertDialogFooter>
          <AlertDialogCancel>{t().common.cancel}</AlertDialogCancel>
          <AlertDialogAction
            variant={isDestructive ? 'destructive' : 'default'}
            pending={state === 'busy'}
            onClick={(e) => {
              e.preventDefault()
              void confirm()
            }}
          >
            {action}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
