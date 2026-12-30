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
    case 'signing-in':
      return (
        <Offer
          key="signing-in"
          label="Artifact Share へのログイン"
          title="ブラウザでログインしてください"
          live
          takesFocus
          action={
            <Button variant="outline" onClick={sharing.giveUp}>
              キャンセル
            </Button>
          }
        >
          {own ? (
            <p className="text-foreground">
              ブラウザに {own.email}{' '}
              と表示されていれば、そのままログインしてください。別のアカウントのときは、ブラウザでアカウントを切り替えてください
            </p>
          ) : (
            <p>ログインが終わったら、このアプリに戻ってください</p>
          )}
        </Offer>
      )
    case 'stopped':
      return (
        <p role="status" className="text-muted-foreground text-sm">
          ログインをキャンセルしました
        </p>
      )
    case 'sign-in-failed':
      return (
        <ErrorNote>
          ログインできませんでした。もう一度お試しください。問題が続くときは、ネットワークを確認してください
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
