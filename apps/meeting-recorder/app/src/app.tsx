import { useState } from 'react'

import {
  type Meeting,
  type Setup,
  listMeetings,
  loadSetup,
  onNewMeeting,
} from './api'
import {
  ALL_COMPANIES,
  accessOf,
  filterAfterMove,
  isListed,
  knownCompanies,
  usableFilter,
} from './companies'
import { FinishingScreen } from './finishing-screen'
import { usePolling, useSubscription } from './hooks'
import { useMinutesQueue } from './minutes-queue'
import { NewMeetingScreen } from './new-meeting-screen'
import { usePages } from './page-sync'
import { RecordingScreen } from './recording-screen'
import { ReviewScreen } from './review-screen'
import { WithSidebar } from './sidebar'
import { useAssistants } from './use-assistants'

const RECORDING_POLL_MS = 200
const POLL_MS = 1000

export function App() {
  const [meetings, setMeetings] = useState<Meeting[]>()
  const [setup, setSetup] = useState<Setup>()
  const [error, setError] = useState(false)
  const [company, setCompany] = useState(ALL_COMPANIES)
  const [openId, setOpenId] = useState<number>()
  const [arrivedId, setArrivedId] = useState<number>()
  const recording = meetings?.find((m) => m.status.state === 'recording')

  const { failingPages, updatePages } = usePages()
  const refresh = async () => {
    try {
      const [nextMeetings, nextSetup] = await Promise.all([
        listMeetings(),
        loadSetup(),
      ])
      setMeetings(nextMeetings)
      const current = nextMeetings.find((m) => m.status.state === 'recording')
      if (current) {
        setOpenId(current.id)
        setArrivedId(current.id)
        setCompany(ALL_COMPANIES)
      } else {
        const isOpen = ({ id }: Meeting) => id === openId
        const was = meetings?.find(isOpen)
        const now = nextMeetings.find(isOpen)
        setCompany((chosen) => filterAfterMove(chosen, was, now))
      }
      setSetup(nextSetup)
      setError(false)
      updatePages(nextMeetings)
      writeNext(nextMeetings)
    } catch (e) {
      console.error(e)
      setError(true)
    }
  }
  const { phaseOf, writeNext } = useMinutesQueue(refresh)
  useAssistants()
  usePolling(refresh, recording ? RECORDING_POLL_MS : POLL_MS)

  const signedInTo = setup?.companies ?? []
  const companies = knownCompanies(meetings ?? [], signedInTo)
  const leave = () => setOpenId(undefined)

  useSubscription(() => onNewMeeting(leave))

  if (recording?.status.state === 'recording') {
    return (
      <RecordingScreen
        key={recording.id}
        meeting={recording}
        meetings={meetings ?? []}
        status={recording.status}
        access={accessOf(recording, companies, signedInTo)}
        onChanged={refresh}
      />
    )
  }
  const filter = usableFilter(company, companies, meetings ?? [])
  const meeting = meetings?.find((m) => m.id === openId && isListed(m, filter))
  const access = meeting && accessOf(meeting, companies, signedInTo)
  return (
    <WithSidebar
      meetings={meetings ?? []}
      companies={companies}
      phaseOf={phaseOf}
      openId={meeting?.id}
      onOpen={(id) => {
        setArrivedId(undefined)
        setOpenId(id)
      }}
      filter={filter}
      onFilter={setCompany}
    >
      {!meeting || !access ? (
        <NewMeetingScreen
          setup={setup}
          meetings={meetings ?? []}
          companies={companies}
          error={error}
          onStarted={refresh}
          onTried={refresh}
        />
      ) : meeting.status.state === 'transcribed' ? (
        <ReviewScreen
          key={meeting.id}
          meeting={meeting}
          meetings={meetings ?? []}
          access={access}
          pageFails={failingPages.has(meeting.id)}
          onOpen={(id) => {
            const next = meetings?.find((m) => m.id === id)
            if (next && !isListed(next, filter)) setCompany(ALL_COMPANIES)
            setArrivedId(id)
            setOpenId(id)
          }}
          phase={phaseOf(meeting)}
          hasArrived={meeting.id === arrivedId}
          onDeleted={leave}
          onChanged={refresh}
        />
      ) : (
        <FinishingScreen
          key={meeting.id}
          meeting={meeting}
          meetings={meetings ?? []}
          hasArrived={meeting.id === arrivedId}
          modelReady={setup?.model.state === 'ready'}
          access={access}
          onChanged={refresh}
        />
      )}
    </WithSidebar>
  )
}
