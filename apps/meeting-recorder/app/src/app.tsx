import { useState } from 'react'

import {
  type Meeting,
  type Setup,
  listMeetings,
  loadSetup,
  onNewMeeting,
} from './api'
import { FinishingScreen } from './finishing-screen'
import { usePolling, useSubscription } from './hooks'
import { NewMeetingScreen } from './new-meeting-screen'
import { usePages } from './page-sync'
import { RecordingScreen } from './recording-screen'
import { ReviewScreen } from './review-screen'
import { WithSidebar } from './sidebar'

const RECORDING_POLL_MS = 200
const POLL_MS = 1000

export function App() {
  const [meetings, setMeetings] = useState<Meeting[]>()
  const [setup, setSetup] = useState<Setup>()
  const [error, setError] = useState(false)
  const [openId, setOpenId] = useState<number>()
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
      if (current) setOpenId(current.id)
      setSetup(nextSetup)
      setError(false)
      updatePages(nextMeetings, nextSetup)
    } catch (e) {
      console.error(e)
      setError(true)
    }
  }
  usePolling(refresh, recording ? RECORDING_POLL_MS : POLL_MS)

  const hasPages = setup?.has_pages ?? false
  const leave = () => setOpenId(undefined)

  useSubscription(() => onNewMeeting(leave))

  if (recording?.status.state === 'recording') {
    return (
      <RecordingScreen
        key={recording.id}
        meeting={recording}
        meetings={meetings ?? []}
        status={recording.status}
        hasPages={hasPages}
      />
    )
  }
  const meeting = meetings?.find((m) => m.id === openId)
  return (
    <WithSidebar
      meetings={meetings ?? []}
      openId={meeting?.id}
      onOpen={setOpenId}
    >
      {!meeting ? (
        <NewMeetingScreen
          setup={setup}
          error={error}
          onStarted={refresh}
          onTried={refresh}
        />
      ) : meeting.status.state === 'transcribed' ? (
        <ReviewScreen
          key={meeting.id}
          meeting={meeting}
          meetings={meetings ?? []}
          signedIn={setup?.signed_in === true && !meeting.upload?.other_account}
          hasPages={hasPages}
          pageFails={failingPages.has(meeting.id)}
          onDeleted={leave}
          onRedone={refresh}
        />
      ) : (
        <FinishingScreen
          key={meeting.id}
          meeting={meeting}
          modelReady={setup?.model.state === 'ready'}
          hasPages={hasPages}
          onChanged={refresh}
        />
      )}
    </WithSidebar>
  )
}
