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
import { type ReactNode, useState } from 'react'

import { ErrorNote, Hint } from './parts'

export function Confirm({
  children,
  hint,
  title,
  details,
  action,
  isDestructive,
  failure,
  run,
}: {
  children: ReactNode
  hint?: string
  title: string
  details: ReactNode
  action: string
  isDestructive?: boolean
  failure?: string
  run: () => Promise<void>
}) {
  const [open, setOpen] = useState(false)
  const [state, setState] = useState<'idle' | 'busy' | 'failed'>('idle')
  const show = (next: boolean) => {
    setOpen(next)
    if (next) setState('idle')
  }
  const confirm = async () => {
    setState('busy')
    try {
      await run()
      setOpen(false)
    } catch (e) {
      console.error(e)
      setState('failed')
    }
  }
  const trigger = <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
  return (
    <AlertDialog open={open} onOpenChange={show}>
      {hint ? <Hint label={hint}>{trigger}</Hint> : trigger}
      <AlertDialogContent className="data-[size=default]:sm:max-w-md">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription asChild>
            <div className="flex flex-col gap-2">{details}</div>
          </AlertDialogDescription>
        </AlertDialogHeader>
        {state === 'failed' && failure && <ErrorNote>{failure}</ErrorNote>}
        <AlertDialogFooter>
          <AlertDialogCancel>やめる</AlertDialogCancel>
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
