import { BrandMark } from '@artifactshare/ui/brand-mark'
import { Button } from '@artifactshare/ui/button'
import { MicrophoneIcon } from '@phosphor-icons/react'
import { useState } from 'react'

import { type Notice, answerNotice, loadNotice } from './api'
import { usePolling } from './hooks'
import { ErrorNote } from './parts'
import { t } from './i18n/text.ts'

const POLL_MS = 1000

export function NoticeScreen() {
  const [notice, setNotice] = useState<Notice>()
  const [busy, setBusy] = useState(false)
  const [failed, setFailed] = useState(false)

  usePolling(
    () =>
      loadNotice().then((loaded) => loaded && setNotice(loaded), console.error),
    POLL_MS,
  )

  if (!notice) return null
  const answer = async (accept: boolean) => {
    setBusy(true)
    setFailed(false)
    try {
      await answerNotice(accept)
    } catch (e) {
      console.error(e)
      setFailed(true)
    }
    setBusy(false)
  }
  const text = t().notice
  const isStart = notice.kind === 'started'
  return (
    <main className="border-border-strong flex h-full flex-col gap-2 border p-5">
      <h1 className="flex items-center gap-2 text-base font-semibold">
        <BrandMark size={20} aria-hidden="true" />
        {isStart ? text.start : text.end}
      </h1>
      {failed ? (
        <ErrorNote>{isStart ? text.startFailed : text.stopFailed}</ErrorNote>
      ) : (
        <p className="text-muted-foreground text-sm text-pretty">
          {isStart ? text.usesMic(text.apps[notice.app]) : text.stopsSoon}
        </p>
      )}
      <div className="mt-auto flex gap-2">
        {isStart ? (
          <>
            <Button onClick={() => answer(true)} disabled={busy}>
              <MicrophoneIcon weight="fill" aria-hidden="true" />
              {t().record.start}{' '}
            </Button>
            <Button
              variant="ghost"
              onClick={() => answer(false)}
              disabled={busy}
            >
              {text.decline}
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="outline"
              onClick={() => answer(false)}
              disabled={busy}
            >
              {text.goOn}
            </Button>
            <Button
              variant="ghost"
              onClick={() => answer(true)}
              disabled={busy}
            >
              {text.stopNow}
            </Button>
          </>
        )}
      </div>
    </main>
  )
}
