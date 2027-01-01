import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@artifactshare/ui/tabs'
import { useState } from 'react'

import { Accounts } from './accounts'
import { AgentSkillSection } from './agent-skill'
import {
  AssistantPrompts,
  AssistantWays,
  useAssistantWays,
} from './assistant-ways'
import { AppUpdate } from './app-update'
import type { Calendar, Company, Meeting, Setup } from './api'
import { CalendarLink } from './calendar-link'
import { LanguageField } from './language-field'
import { Heading, Page } from './parts'
import { MicCheck } from './setup-steps'
import { MeetingBar } from './sidebar'
import { SpeechModels } from './speech-models'
import { t } from './i18n/text.ts'

const TABS = ['general', 'speech', 'links', 'ai'] as const
type View = (typeof TABS)[number] | 'prompts'
type Place = { view: View; isBack?: boolean; asks: number }
const SECTIONS = 'flex flex-col gap-10'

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
  const ways = useAssistantWays()
  const [chosen, setChosen] = useState<Place>()
  const { view, isBack }: Omit<Place, 'asks'> =
    chosen?.asks === updateAsks ? chosen : { view: 'general' }
  const show = (next: View, back = false) =>
    setChosen({ view: next, isBack: back, asks: updateAsks })
  if (view === 'prompts')
    return (
      <>
        <MeetingBar />
        <Page key="prompts" className="flex flex-col">
          <AssistantPrompts ways={ways ?? []} onBack={() => show('ai', true)} />
        </Page>
      </>
    )
  return (
    <>
      <MeetingBar />
      <Page>
        <h1 className="text-2xl leading-(--lh-snug) font-semibold">
          {t().settings.title}
        </h1>
        <Tabs
          value={view}
          onValueChange={(name) => show(name as View)}
          className="mt-6 gap-8"
        >
          <TabsList>
            {TABS.map((name) => (
              <TabsTrigger key={name} value={name} className="px-3">
                {t().settings.tabs[name]}
              </TabsTrigger>
            ))}
          </TabsList>
          <TabsContent value="general" className={SECTIONS}>
            <LanguageField />
            {setup && (
              <AppUpdate
                key={updateAsks}
                setup={setup}
                takesFocus={updateAsks > 0 && chosen?.asks !== updateAsks}
                onChecked={onChanged}
              />
            )}
          </TabsContent>
          <TabsContent value="speech" className={SECTIONS}>
            {setup && <SpeechModels setup={setup} onChanged={onChanged} />}
            <section>
              <Heading className="mb-3">{t().setup.mic}</Heading>
              <MicCheck onTried={onChanged} />
            </section>
          </TabsContent>
          <TabsContent value="links" className={SECTIONS}>
            <Accounts
              companies={companies}
              meetings={meetings}
              onChanged={onChanged}
            />
            <CalendarLink calendar={calendar} onChanged={onCalendar} />
          </TabsContent>
          <TabsContent value="ai" className={SECTIONS}>
            <AssistantWays
              ways={ways}
              takesFocus={isBack === true}
              onOpen={() => show('prompts')}
            />
            <AgentSkillSection />
          </TabsContent>
        </Tabs>
      </Page>
    </>
  )
}
