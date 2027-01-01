import { useState } from 'react'
import { toast } from 'sonner'

import {
  type Calendar,
  type Meeting,
  type Setup,
  isRecording,
  listMeetings,
  loadCalendar,
  loadSetup,
  onNewMeeting,
  onUpdateCheck,
} from './api'
import {
  ALL_COMPANIES,
  accessOf,
  filterAfterMove,
  filterOf,
  isListed,
  knownCompanies,
  usableFilter,
} from './companies'
import { usePolling, useStaysTrue, useSubscription } from './hooks'
import { MeetingScreen } from './meeting-screen'
import { useMinutesQueue } from './minutes-queue'
import { NewMeetingScreen } from './new-meeting-screen'
import { usePages } from './page-sync'
import { SettingsScreen } from './settings-screen'
import { type OpenPage, WithSidebar } from './sidebar'
import { useAssistants } from './use-assistants'
import { t } from './i18n/text.ts'

const RECORDING_POLL_MS = 200
const POLL_MS = 1000
const CALENDAR_POLL_MS = 60_000
const SILENT_MIC_MS = 10_000

const pageOf = (meeting: Meeting | undefined, openId: OpenPage): OpenPage =>
  meeting?.id ?? (openId === 'settings' ? openId : undefined)

export function App() {
  const [meetings, setMeetings] = useState<Meeting[]>()
  const [setup, setSetup] = useState<Setup>()
  const [error, setError] = useState(false)
  const [company, setCompany] = useState(ALL_COMPANIES)
  const [calendar, setCalendar] = useState<Calendar>()
  const [openId, setOpenId] = useState<OpenPage>()
  const [arrivedId, setArrivedId] = useState<number>()
  const [updateAsks, setUpdateAsks] = useState(0)
  const recording = meetings?.find(isRecording)

  const { failingPages, updatePages } = usePages()
  const refresh = async () => {
    try {
      const [nextMeetings, nextSetup] = await Promise.all([
        listMeetings(),
        loadSetup(),
      ])
      setMeetings(nextMeetings)
      const current = nextMeetings.find(isRecording)
      if (current && current.id !== recording?.id) {
        setOpenId(current.id)
        setArrivedId(current.id)
        setCompany(filterOf(current))
      } else if (recording && !current) {
        if (openId !== recording.id)
          toast(t().record.ended, {
            action: {
              label: t().record.open,
              onClick: () => open(recording.id),
            },
          })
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
  const open = (id: number) => {
    const next = meetings?.find((m) => m.id === id)
    if (next)
      setCompany((chosen) => {
        if (isListed(next, chosen)) return chosen
        return recording ? filterOf(next) : ALL_COMPANIES
      })
    setArrivedId(id)
    setOpenId(id)
  }
  const { phaseOf, writeNext } = useMinutesQueue(refresh)
  useAssistants()
  const micIsSilent = useStaysTrue(
    recording?.status.mic_level === 0,
    SILENT_MIC_MS,
  )
  usePolling(refresh, recording ? RECORDING_POLL_MS : POLL_MS)

  const readCalendar = async () => {
    try {
      setCalendar(await loadCalendar())
    } catch (e) {
      console.error(e)
    }
  }
  usePolling(readCalendar, CALENDAR_POLL_MS)

  const signedInTo = setup?.companies ?? []
  const companies = knownCompanies(meetings ?? [], signedInTo)
  const leave = () => setOpenId(undefined)

  useSubscription(onNewMeeting, leave)
  useSubscription(onUpdateCheck, () => {
    if (recording) {
      toast(t().update.afterRecording)
      return
    }
    setOpenId('settings')
    setUpdateAsks((asks) => asks + 1)
    void refresh()
  })

  const filter = usableFilter(company, companies, meetings ?? [])
  const meeting =
    meetings?.find((m) => m.id === openId && isListed(m, filter)) ?? recording
  const page = pageOf(meeting, openId)
  const access = meeting && accessOf(meeting, companies, signedInTo)
  return (
    <WithSidebar
      meetings={meetings ?? []}
      companies={companies}
      phaseOf={phaseOf}
      openId={page}
      onOpen={(id) => {
        setArrivedId(undefined)
        setUpdateAsks(0)
        setOpenId(id)
      }}
      filter={filter}
      onFilter={setCompany}
      recording={recording}
    >
      {page === 'settings' ? (
        <SettingsScreen
          setup={setup}
          updateAsks={updateAsks}
          meetings={meetings ?? []}
          companies={companies}
          calendar={calendar}
          onCalendar={readCalendar}
          onChanged={refresh}
        />
      ) : !meeting || !access ? (
        <NewMeetingScreen
          setup={setup}
          meetings={meetings ?? []}
          companies={companies}
          error={error}
          calendar={calendar}
          onCalendar={readCalendar}
          onOpen={open}
          onStarted={refresh}
          onTried={refresh}
        />
      ) : (
        <MeetingScreen
          key={meeting.id}
          meeting={meeting}
          meetings={meetings ?? []}
          access={access}
          pageFails={failingPages.has(meeting.id)}
          onOpen={open}
          recording={recording}
          micIsSilent={micIsSilent}
          modelReady={setup?.model.state === 'ready'}
          phase={phaseOf(meeting)}
          hasArrived={meeting.id === arrivedId}
          onDeleted={leave}
          onChanged={refresh}
        />
      )}
    </WithSidebar>
  )
}
