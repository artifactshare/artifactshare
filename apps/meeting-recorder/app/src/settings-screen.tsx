import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from '@artifactshare/ui/tabs'
import { useState } from 'react'

import { Accounts } from './accounts'
import {
  AgentSkillDetails,
  AgentSkillSection,
  useAgentSkill,
} from './agent-skill'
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
type Detail = 'prompts' | 'skill'
type View = (typeof TABS)[number] | Detail
type Place = { view: View; from?: Detail; asks: number }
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
  const [skill, setSkill] = useAgentSkill()
  const [chosen, setChosen] = useState<Place>()
  const { view, from }: Omit<Place, 'asks'> =
    chosen?.asks === updateAsks ? chosen : { view: 'general' }
  const show = (next: View, left?: Detail) =>
    setChosen({ view: next, from: left, asks: updateAsks })
  if (view === 'prompts' || view === 'skill')
    return (
      <>
        <MeetingBar />
        <Page key={view} className="flex flex-col">
          {view === 'skill' && skill ? (
            <AgentSkillDetails skill={skill} onBack={() => show('ai', view)} />
          ) : (
            <AssistantPrompts
              ways={ways?.ready ?? []}
              onBack={() => show('ai', view)}
            />
          )}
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
              takesFocus={from === 'prompts'}
              onOpen={() => show('prompts')}
            />
            <AgentSkillSection
              skill={skill}
              onSkill={setSkill}
              takesFocus={from === 'skill'}
              onOpen={() => show('skill')}
            />
          </TabsContent>
        </Tabs>
      </Page>
    </>
  )
}
