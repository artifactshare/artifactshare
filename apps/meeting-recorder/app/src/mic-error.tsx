import { Button } from '@artifactshare/ui/button'
import { NoticeBanner } from '@artifactshare/ui/notice-banner'
import { type ReactNode, useState } from 'react'

import { openMicSettings } from './api'
import { t } from './i18n/text.ts'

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
        <p>{t().setup.settingsFailed}</p>
      ) : (
        <Button variant="outline" size="sm" onClick={open}>
          {t().setup.openMicSettings}
        </Button>
      )}
    </NoticeBanner>
  )
}

export function StartError({ className }: { className?: string }) {
  return <MicError className={className}>{t().setup.startFailed}</MicError>
}
