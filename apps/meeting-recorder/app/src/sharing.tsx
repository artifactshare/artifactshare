import { Button } from '@artifactshare/ui/button'
import type { ComponentProps } from 'react'

import { openShared } from './api'
import { EditedNotice } from './pages'
import { ErrorNote, Offer } from './parts'
import {
  type SharingWork,
  type SignInWork,
  isBusy,
  sharingLabel,
} from './use-sharing'

export function SharingNotice({ sharing }: { sharing: SignInWork }) {
  const { own } = sharing
  switch (sharing.state.step) {
    case 'signing-in': {
      const { code } = sharing.state
      return (
        <Offer
          key="signing-in"
          label="Artifact Share へのログイン"
          title="ブラウザで許可してください"
          live
          takesFocus
          action={
            <>
              <p className="text-lg font-semibold tracking-wider tabular-nums">{`${code.slice(0, 4)}-${code.slice(4)}`}</p>
              <Button variant="outline" onClick={sharing.giveUp}>
                キャンセル
              </Button>
            </>
          }
        >
          {own && (
            <p className="text-foreground">
              ブラウザで {own.email} に切り替えてから許可してください。
            </p>
          )}
          <p>
            Artifact Share
            の画面に、同じコードが出ていることを確認してから許可してください
          </p>
        </Offer>
      )
    }
    case 'sign-in-failed':
      return (
        <ErrorNote>
          Artifact Share にログインできませんでした。もう一度お試しください
        </ErrorNote>
      )
    case 'confirm': {
      const { company } = sharing.state
      return (
        <Offer
          key={company.id}
          label="保存先の確認"
          title={`この会議を ${company.name} に保存しますか？`}
          live
          isWaiting={false}
          takesFocus
          action={
            <div className="flex flex-wrap gap-2">
              <Button onClick={() => sharing.confirm?.('save')}>
                保存する
              </Button>
              <Button
                variant="outline"
                onClick={() => sharing.confirm?.('sign-in')}
              >
                別の会社でログイン
              </Button>
              <Button variant="ghost" onClick={() => sharing.confirm?.('stop')}>
                キャンセル
              </Button>
            </div>
          }
        >
          {company.email}{' '}
          でログインしています。キャンセルしても、ログインはそのままです
        </Offer>
      )
    }
    case 'wrong-account':
      return (
        <ErrorNote>
          ログインしたのは {sharing.state.company.email}{' '}
          でした（こちらのログインもそのままです）。{own?.name}{' '}
          にはログインできていません。ブラウザで {own?.email}{' '}
          に切り替えてから、もう一度お試しください
        </ErrorNote>
      )
    case 'save-failed':
      return (
        <ErrorNote>
          Artifact Share
          に保存できませんでした。ネットワークを確認して、もう一度お試しください
        </ErrorNote>
      )
    case 'edited':
      return <EditedNotice />
    case 'idle':
    case 'opening':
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
  label: string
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
  const shown = sharingLabel(sharing, label)
  const place = /^Artifact Share [でに]/.exec(shown)?.[0] ?? ''
  return (
    <Button
      variant={variant}
      size="sm"
      className="ml-1"
      onClick={open}
      disabled={isBusy(sharing) || sharing.access.mustChoose}
    >
      <span aria-live="polite">
        <span className="max-tablet:sr-only">{place}</span>
        {shown.slice(place.length)}
      </span>
    </Button>
  )
}
