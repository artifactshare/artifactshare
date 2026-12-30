import { Button } from '@artifactshare/ui/button'
import { type ReactNode, useRef, useState } from 'react'

import {
  type Calendar,
  cancelCalendar,
  connectCalendar,
  disconnectCalendar,
} from './api'
import { Confirm } from './confirm'
import { ErrorNote, Heading } from './parts'

export function CalendarLink({
  calendar,
  onChanged,
  later,
}: {
  calendar: Calendar | undefined
  onChanged: () => Promise<void>
  later?: ReactNode
}) {
  const section = useRef<HTMLElement>(null)
  if (!calendar || calendar.state === 'unavailable') return null
  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-label="Google カレンダー"
      className="flex flex-col items-start gap-3 outline-none"
    >
      <Heading>Google カレンダー</Heading>
      {calendar.state === 'on' ? (
        <div className="flex w-full flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <p className="text-muted-foreground min-w-0 flex-1 basis-56 wrap-anywhere">
            {calendar.account
              ? `${calendar.account} の今日の予定を表示しています`
              : '今日の予定を表示しています'}
          </p>
          <Confirm
            title="カレンダーとの接続を解除しますか？"
            details={
              <p>
                今日の予定が表示されなくなります。録音した会議はそのまま残ります。
              </p>
            }
            action="解除する"
            failure="解除できませんでした。もう一度お試しください"
            run={async () => {
              await disconnectCalendar()
              await onChanged()
            }}
            focusAfter={() => section.current?.focus()}
          >
            <Button variant="ghost" size="sm" className="text-muted-foreground">
              接続を解除
            </Button>
          </Confirm>
        </div>
      ) : (
        <Connect
          hasExpired={calendar.expired}
          later={later}
          onConnected={async () => {
            await onChanged()
            section.current?.focus()
          }}
        />
      )}
    </section>
  )
}

const focusNow = (button: HTMLButtonElement | null) => button?.focus()

function Connect({
  hasExpired,
  later,
  onConnected,
}: {
  hasExpired: boolean
  later: ReactNode
  onConnected: () => Promise<void>
}) {
  const [state, setState] = useState<'idle' | 'waiting' | 'failed'>('idle')
  const [hasTried, setHasTried] = useState(false)
  const isStopped = useRef(false)
  const connect = async () => {
    isStopped.current = false
    setState('waiting')
    setHasTried(true)
    try {
      await connectCalendar()
      await onConnected()
      setState('idle')
    } catch (e) {
      console.error(e)
      setState(isStopped.current ? 'idle' : 'failed')
    }
  }
  return (
    <>
      {hasExpired ? (
        <ErrorNote>
          カレンダーを読み込めなくなりました。もう一度つなぐと、今日の予定がまた表示されます
        </ErrorNote>
      ) : (
        <p className="text-muted-foreground text-sm text-pretty">
          つなぐと、今日の会議が「新しい会議」に並びます。録音に予定の名前が付き、毎週の会議なら前回とつながります。自分のカレンダーの予定を読むだけで、変更はしません。
        </p>
      )}
      {state === 'waiting' ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="text-sm">
            ブラウザで Google にログインして、許可してください
          </p>
          <Button
            ref={focusNow}
            variant="ghost"
            size="sm"
            onClick={() => {
              isStopped.current = true
              void cancelCalendar()
            }}
          >
            キャンセル
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            ref={hasTried ? focusNow : undefined}
            variant="outline"
            onClick={connect}
          >
            {hasExpired ? 'もう一度つなぐ' : 'Google カレンダーにつなぐ'}
          </Button>
          {later}
        </div>
      )}
      {state === 'failed' && (
        <ErrorNote>
          つなげませんでした。ネットワークを確認して、もう一度お試しください。Google
          の画面では、カレンダーを見る許可にチェックを入れてください
        </ErrorNote>
      )}
    </>
  )
}
