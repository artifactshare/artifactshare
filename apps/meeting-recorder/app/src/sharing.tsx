import { Button } from '@artifactshare/ui/button'
import type { ComponentProps, ReactNode } from 'react'

import { openShared } from './api'
import { EditedNotice } from './pages'
import { ErrorNote, Offer } from './parts'
import {
  type SharingWork,
  type SignInWork,
  isBusy,
  sharingLabel,
} from './use-sharing'
import { t } from './i18n/text.ts'

export function SharingNotice({ sharing }: { sharing: SignInWork }) {
  const { own } = sharing
  const text = t()
  switch (sharing.state.step) {
    case 'signing-in':
      return (
        <Offer
          key="signing-in"
          label={text.signIn.label}
          title={text.signIn.title}
          live
          takesFocus
          action={
            <Button variant="outline" onClick={sharing.giveUp}>
              {' '}
              {text.common.cancel}
            </Button>
          }
        >
          {own ? (
            <p className="text-foreground">
              {text.signIn.asAccount(own.email)}
            </p>
          ) : (
            <p>{text.signIn.comeBack}</p>
          )}
        </Offer>
      )
    case 'stopped':
      return (
        <p role="status" className="text-muted-foreground text-sm">
          {text.signIn.cancelled}
        </p>
      )
    case 'sign-in-failed':
      return <ErrorNote>{text.signIn.failed}</ErrorNote>
    case 'confirm': {
      const { company } = sharing.state
      return (
        <Offer
          key={company.id}
          label={text.save.label}
          title={text.save.title(company.name)}
          live
          isWaiting={false}
          takesFocus
          action={
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => sharing.confirm?.('save')}>
                {text.save.action}{' '}
              </Button>
              <Button
                variant="outline"
                onClick={() => sharing.confirm?.('sign-in')}
              >
                {text.accounts.signInOther}{' '}
              </Button>
              <Button variant="ghost" onClick={() => sharing.confirm?.('stop')}>
                {' '}
                {text.common.cancel}
              </Button>
            </div>
          }
        >
          {text.save.body(company.email)}
        </Offer>
      )
    }
    case 'wrong-account':
      return (
        <ErrorNote>
          {text.signIn.wrongAccount(
            sharing.state.company.email,
            own?.name,
            own?.email,
          )}
        </ErrorNote>
      )
    case 'save-failed':
      return <ErrorNote>{text.save.failed}</ErrorNote>
    case 'edited':
      return <EditedNotice />
    case 'idle':
    case 'saving':
      return null
  }
}

export function SaveButton<T>({
  id,
  sharing,
  variant,
  label,
  needsSignIn,
  save,
  onSaved,
}: {
  id: number
  sharing: SharingWork
  variant?: ComponentProps<typeof Button>['variant']
  label: ReactNode
  needsSignIn?: boolean
  save: () => Promise<T>
  onSaved: (saved: T) => void
}) {
  const open = async () => {
    const saved = await sharing.share(save, needsSignIn)
    if (!saved) return
    onSaved(saved)
    await openShared(id, 'minutes').catch(console.error)
  }

  return (
    <Button
      variant={variant}
      size="sm"
      className="ml-1"
      onClick={open}
      disabled={isBusy(sharing) || sharing.access.mustChoose}
    >
      <span aria-live="polite">{sharingLabel(sharing, label)}</span>
    </Button>
  )
}
