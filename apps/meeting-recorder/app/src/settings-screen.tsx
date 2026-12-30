import { Accounts } from './accounts'
import { AgentSkillSection } from './agent-skill'
import type { Calendar, Company, Meeting } from './api'
import { CalendarLink } from './calendar-link'
import { Heading, Page } from './parts'
import { MicCheck } from './setup-steps'
import { MeetingBar } from './sidebar'

export function SettingsScreen({
  meetings,
  companies,
  calendar,
  onCalendar,
  onChanged,
}: {
  meetings: Meeting[]
  companies: Company[]
  calendar: Calendar | undefined
  onCalendar: () => Promise<void>
  onChanged: () => Promise<void>
}) {
  return (
    <>
      <MeetingBar />
      <Page className="flex flex-col gap-10">
        <h1 className="text-2xl leading-(--lh-snug) font-semibold">設定</h1>
        <CalendarLink calendar={calendar} onChanged={onCalendar} />
        <Accounts
          companies={companies}
          meetings={meetings}
          onChanged={onChanged}
        />
        <section className="text-sm">
          <Heading className="mb-3">マイクの確認</Heading>
          <MicCheck onTried={onChanged} />
        </section>
        <AgentSkillSection />
      </Page>
    </>
  )
}
