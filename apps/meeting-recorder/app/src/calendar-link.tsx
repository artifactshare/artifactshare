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
import { t } from './i18n/text.ts'

export function CalendarLink({
  calendar,
  onChanged,
  later,
}: {
  calendar: Calendar | undefined
  onChanged: () => Promise<void>
  later?: ReactNode
}) {
  const text = t().calendar
  const section = useRef<HTMLElement>(null)
  if (!calendar || calendar.state === 'unavailable') return null
  return (
    <section
      ref={section}
      tabIndex={-1}
      aria-label={text.title}
      className="flex flex-col items-start gap-3 outline-none"
    >
      <Heading>{text.title}</Heading>
      {calendar.state === 'on' ? (
        <div className="flex w-full flex-wrap items-center gap-x-4 gap-y-2 text-sm">
          <p className="text-muted-foreground min-w-0 flex-1 basis-56 wrap-anywhere">
            {text.showing(calendar.account)}
          </p>
          <Confirm
            title={text.disconnectTitle}
            details={<p>{text.disconnectBody}</p>}
            action={text.disconnectAction}
            failure={text.disconnectFailed}
            run={async () => {
              await disconnectCalendar()
              await onChanged()
            }}
            focusAfter={() => section.current?.focus()}
          >
            <Button variant="ghost" size="sm" className="text-muted-foreground">
              {text.disconnect}{' '}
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
  const text = t().calendar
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
        <ErrorNote>{text.expired}</ErrorNote>
      ) : (
        <p className="text-muted-foreground max-w-[40em] text-sm text-pretty">
          {text.body}
        </p>
      )}
      {state === 'waiting' ? (
        <div className="flex flex-wrap items-center gap-3">
          <p role="status" className="text-sm">
            {text.waiting}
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
            {t().common.cancel}{' '}
          </Button>
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            ref={hasTried ? focusNow : undefined}
            variant="outline"
            onClick={connect}
          >
            {hasExpired ? text.reconnect : text.connect}
          </Button>
          {later}
        </div>
      )}
      {state === 'failed' && <ErrorNote>{text.failed}</ErrorNote>}
    </>
  )
}
