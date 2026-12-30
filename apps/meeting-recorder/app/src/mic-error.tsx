import { Button } from '@artifactshare/ui/button'
import { NoticeBanner } from '@artifactshare/ui/notice-banner'
import { type ReactNode, useState } from 'react'

import { openMicSettings } from './api'

export function MicError({
  className,
  children,
}: {
  className?: string
  children: ReactNode
}) {
  const [failed, setFailed] = useState(false)
  const open = () =>
    openMicSettings().catch((e) => {
      console.error(e)
      setFailed(true)
    })
  return (
    <NoticeBanner kind="error" className={className}>
      <p>{children}</p>
      {failed ? (
        <p>
          設定を開けませんでした。PC
          の設定で「マイク」を検索すると、許可を確認できます
        </p>
      ) : (
        <Button variant="outline" size="sm" onClick={open}>
          マイクの設定を開く
        </Button>
      )}
    </NoticeBanner>
  )
}

export function StartError({ className }: { className?: string }) {
  return (
    <MicError className={className}>
      録音は始まっていません。マイクがつながっているか、このアプリにマイクが許可されているかを確認して、もう一度お試しください
    </MicError>
  )
}
