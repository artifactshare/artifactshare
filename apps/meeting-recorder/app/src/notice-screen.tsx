import { BrandMark } from '@artifactshare/ui/brand-mark'
import { Button } from '@artifactshare/ui/button'
import { MicrophoneIcon } from '@phosphor-icons/react'
import { useState } from 'react'

import { type Notice, answerNotice, loadNotice } from './api'
import { usePolling } from './hooks'
import { ErrorNote } from './parts'

const POLL_MS = 1000
const APPS = { zoom: 'Zoom ', teams: 'Teams ', browser: 'ブラウザ' }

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
  const isStart = notice.kind === 'started'
  return (
    <main className="border-border-strong flex h-full flex-col gap-2 border p-5">
      <h1 className="flex items-center gap-2 text-base font-semibold">
        <BrandMark size={20} aria-hidden="true" />
        {isStart ? '会議を録音しますか？' : '会議が終わったようです'}
      </h1>
      {failed ? (
        <ErrorNote>
          {isStart
            ? '録音を始められませんでした'
            : '録音を止められませんでした'}
          。もう一度お試しください
        </ErrorNote>
      ) : (
        <p className="text-muted-foreground text-sm text-pretty">
          {isStart
            ? `${APPS[notice.app]}がマイクを使っています。参加者の同意を取ってから始めてください`
            : 'まもなく録音を止めて、文字起こしを始めます'}
        </p>
      )}
      <div className="mt-auto flex gap-2">
        {isStart ? (
          <>
            <Button onClick={() => answer(true)} disabled={busy}>
              <MicrophoneIcon weight="fill" aria-hidden="true" />
              録音を始める
            </Button>
            <Button
              variant="ghost"
              onClick={() => answer(false)}
              disabled={busy}
            >
              録音しない
            </Button>
          </>
        ) : (
          <>
            <Button
              variant="outline"
              onClick={() => answer(false)}
              disabled={busy}
            >
              録音を続ける
            </Button>
            <Button
              variant="ghost"
              onClick={() => answer(true)}
              disabled={busy}
            >
              今すぐ止める
            </Button>
          </>
        )}
      </div>
    </main>
  )
}
