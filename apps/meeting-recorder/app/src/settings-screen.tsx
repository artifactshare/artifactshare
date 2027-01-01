import { Accounts } from './accounts'
import { AgentSkillSection } from './agent-skill'
import { AssistantWays } from './assistant-ways'
import { AppUpdate } from './app-update'
import type { Calendar, Company, Meeting, Setup } from './api'
import { CalendarLink } from './calendar-link'
import { LanguageField } from './language-field'
import { Heading, Page } from './parts'
import { MicCheck } from './setup-steps'
import { MeetingBar } from './sidebar'
import { t } from './i18n/text.ts'

export function SettingsScreen({
  setup,
  updateAsks,
  meetings,
  companies,
  calendar,
  onCalendar,
  onChanged,
}: {
  setup: Setup | undefined
  updateAsks: number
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
        <h1 className="text-2xl leading-(--lh-snug) font-semibold">
          {t().settings.title}
        </h1>
        <LanguageField />
        {setup && (
          <AppUpdate
            key={updateAsks}
            setup={setup}
            takesFocus={updateAsks > 0}
            onChecked={onChanged}
          />
        )}
        <CalendarLink calendar={calendar} onChanged={onCalendar} />
        <Accounts
          companies={companies}
          meetings={meetings}
          onChanged={onChanged}
        />
        <section className="text-sm">
          <Heading className="mb-3">{t().setup.mic}</Heading>
          <MicCheck onTried={onChanged} />
        </section>
        <AgentSkillSection />
        <AssistantWays />
      </Page>
    </>
  )
}
