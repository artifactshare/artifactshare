import { Button } from '@artifactshare/ui/button'
import { MicrophoneIcon } from '@phosphor-icons/react'
import { useState } from 'react'

import {
  type Calendar,
  type Company,
  type Meeting,
  type PlannedEvent,
  type Setup,
  isSetUp,
  startMeeting,
} from './api'
import { CalendarLink } from './calendar-link'
import { StartError } from './mic-error'
import { NextOffer } from './next-offer'
import { CopyButton, ErrorNote, Lead, Page } from './parts'
import { LaterToday, NextMeeting } from './planned-meetings'
import { SetupSteps } from './setup-steps'
import { MeetingBar } from './sidebar'
import { todayOf } from './today'
import { UpdateNotice } from './update-notice'
import { t } from './i18n/text.ts'

const UNPLANNED = 'unplanned'

export function NewMeetingScreen({
  setup,
  meetings,
  companies,
  error,
  calendar,
  onCalendar,
  onOpen,
  onStarted,
  onTried,
}: {
  setup: Setup | undefined
  meetings: Meeting[]
  companies: Company[]
  error: boolean
  calendar: Calendar | undefined
  onCalendar: () => Promise<void>
  onOpen: (id: number) => void
  onStarted: () => Promise<void>
  onTried: () => Promise<void>
}) {
  const [starting, setStarting] = useState<string>()
  const today = todayOf(calendar, meetings)
  const { next } = today
  const [startError, setStartError] = useState<string>()

  const start = async (event?: PlannedEvent) => {
    const id = event?.id ?? UNPLANNED
    setStarting(id)
    setStartError(undefined)
    try {
      await startMeeting(event ? { is: 'event', id: event.id } : { is: 'not' })
      await onStarted()
    } catch (e) {
      console.error(e)
      setStartError(id)
    } finally {
      setStarting(undefined)
    }
  }

  const text = t().record
  const hasExpired = calendar?.state === 'off' && calendar.expired
  const isNew = meetings.length === 0
  return (
    <>
      <MeetingBar />
      <Page className="flex flex-col gap-8">
        <div>
          <h1 className="text-2xl leading-(--lh-snug) font-semibold">
            {text.title}{' '}
          </h1>
          <Lead className="mt-2">
            {t().common.sentences([
              ...(isNew ? [text.lead] : []),
              text.consent,
            ])}
          </Lead>
          {isNew && (
            <p className="text-muted-foreground mt-3 max-w-[40em] text-sm text-pretty">
              {text.spokenLanguage}
            </p>
          )}
          <StartButtons
            next={next}
            starting={starting}
            failed={startError}
            hasPages={companies.some((company) => company.has_pages)}
            onStart={start}
          />
          {error && <ErrorNote className="mt-4">{text.listFailed}</ErrorNote>}
        </div>
        {setup && !error && <SetupSteps setup={setup} onTried={onTried} />}
        {calendar?.state === 'on' && (
          <LaterToday
            today={today}
            hasFailed={calendar.failed}
            starting={starting}
            failed={startError}
            onStart={start}
            onOpen={onOpen}
          />
        )}
        {hasExpired && (
          <CalendarLink calendar={calendar} onChanged={onCalendar} />
        )}
        {setup?.update === 'ready' && <UpdateNotice />}
        {calendar && setup && isSetUp(setup) && !hasExpired && !startError && (
          <NextOffer
            calendar={calendar}
            companies={companies}
            onCalendar={onCalendar}
            onAccounts={onTried}
          />
        )}
      </Page>
    </>
  )
}

function StartButtons({
  next,
  starting,
  failed,
  hasPages,
  onStart,
}: {
  next: PlannedEvent | undefined
  starting: string | undefined
  failed: string | undefined
  hasPages: boolean
  onStart: (event?: PlannedEvent) => void
}) {
  return (
    <>
      {next && (
        <NextMeeting
          event={next}
          isStarting={starting === next.id}
          isDisabled={starting !== undefined && starting !== next.id}
          onStart={() => onStart(next)}
        />
      )}
      <div className="mt-5 flex flex-wrap gap-2">
        <Button
          size="lg"
          className="px-4"
          variant={next ? 'outline' : 'default'}
          onClick={() => onStart()}
          pending={starting === UNPLANNED}
          disabled={starting !== undefined && starting !== UNPLANNED}
          pendingLabel={t().common.preparing}
        >
          <MicrophoneIcon weight="fill" aria-hidden="true" />
          {next ? t().record.startUnplanned : t().record.start}
        </Button>
        <ConsentButton size="lg" hasPages={hasPages} />
      </div>
      {(failed === UNPLANNED || (failed && failed === next?.id)) && (
        <StartError className="mt-4" />
      )}
    </>
  )
}

export function ConsentButton({
  size,
  isCompact,
  hasPages,
}: {
  size: 'sm' | 'lg'
  isCompact?: boolean
  hasPages: boolean
}) {
  return (
    <CopyButton
      size={size}
      isCompact={isCompact}
      label={t().record.copyConsent}
      text={() => t().record.consentRequest(hasPages)}
    />
  )
}
