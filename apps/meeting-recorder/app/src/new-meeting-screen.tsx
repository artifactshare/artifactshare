import { Button } from '@artifactshare/ui/button'
import { MicrophoneIcon } from '@phosphor-icons/react'
import { useState } from 'react'

import { AgentSkillSection } from './agent-skill'
import { Accounts } from './accounts'
import { type Company, type Meeting, type Setup, startMeeting } from './api'
import { CopyButton, ErrorNote, Facts, Lead, Page } from './parts'
import { SetupSteps } from './setup-steps'
import { MeetingBar } from './sidebar'
import { UpdateNotice } from './update-notice'

const consentRequest = (hasPages: boolean) =>
  `この会議を録音して、文字起こしを作成してもよろしいでしょうか。音声は私の PC の中だけに保存します。${
    hasPages ? '文字起こしは、私だけが見られる Web ページに保存します。' : ''
  }差し支えがあればお知らせください。`

export function NewMeetingScreen({
  setup,
  meetings,
  companies,
  error,
  onStarted,
  onTried,
}: {
  setup: Setup | undefined
  meetings: Meeting[]
  companies: Company[]
  error: boolean
  onStarted: () => Promise<void>
  onTried: () => Promise<void>
}) {
  const [starting, setStarting] = useState(false)
  const [startError, setStartError] = useState(false)

  const start = async () => {
    setStarting(true)
    setStartError(false)
    try {
      await startMeeting()
      await onStarted()
    } catch (e) {
      console.error(e)
      setStartError(true)
    } finally {
      setStarting(false)
    }
  }

  return (
    <>
      <MeetingBar />
      <Page className="flex flex-col gap-8">
        <div>
          <h1 className="text-2xl leading-(--lh-snug) font-semibold">
            会議を録音する
          </h1>
          <Lead className="mt-2">
            自分の声と、この PC
            から聞こえる相手の声を録音します。始める前に、参加者の同意を取ってください。
          </Lead>
          <div className="mt-5 flex flex-wrap gap-2">
            <Button
              size="lg"
              className="px-4"
              onClick={start}
              pending={starting}
              pendingLabel="準備しています"
            >
              <MicrophoneIcon weight="fill" aria-hidden="true" />
              録音を始める
            </Button>
            <ConsentButton
              size="lg"
              hasPages={companies.some((company) => company.has_pages)}
            />
          </div>
          <Facts className="mt-3">
            このアプリを開いておくと、Zoom、Teams、ブラウザの会議が始まったときに、録音するかを確認します。会議が終わると、録音は自動で止まります
          </Facts>
          {startError && (
            <ErrorNote className="mt-4">
              録音を始められませんでした。もう一度お試しください
            </ErrorNote>
          )}
          {error && (
            <ErrorNote className="mt-4">
              会議を読み込めませんでした。アプリを開き直してください
            </ErrorNote>
          )}
        </div>
        {setup?.update_ready && <UpdateNotice />}
        {setup && <SetupSteps setup={setup} onTried={onTried} />}
        {setup && (
          <Accounts
            companies={companies}
            meetings={meetings}
            onChanged={onTried}
          />
        )}
        <AgentSkillSection />
      </Page>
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
      label="同意のお願いをコピー"
      text={() => consentRequest(hasPages)}
    />
  )
}
