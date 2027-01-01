import { BrandMark } from '@artifactshare/ui/brand-mark'
import { Button } from '@artifactshare/ui/button'
import { MenuRow } from '@artifactshare/ui/menu-row'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@artifactshare/ui/select'
import {
  Sheet,
  SheetClose,
  SheetContent,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@artifactshare/ui/sheet'
import {
  GearIcon,
  ListIcon,
  PlusIcon,
  RecordIcon,
  WarningCircleIcon,
} from '@phosphor-icons/react'
import {
  type ReactNode,
  createContext,
  useContext,
  useRef,
  useState,
} from 'react'

import { type Company, type Meeting, type Recording, isBusy } from './api'
import { talkOf, useTalks } from './revisions'
import {
  ALL_COMPANIES,
  NO_COMPANY,
  companyLabel,
  isListed,
  ownerOf,
} from './companies'
import { focusPage } from './keep-focus'
import { RecordingTime } from './recording-bar'
import type { Phase } from './minutes-queue'
import { groups, listFacts, titleOf } from './format'
import { t } from './i18n/text.ts'

export type OpenPage = number | 'settings' | undefined

type List = {
  meetings: Meeting[]
  companies: Company[]
  phaseOf: (meeting: Meeting) => Phase | undefined
  openId: OpenPage
  onOpen: (page: OpenPage) => void
  filter: string
  onFilter: (id: string) => void
  recording: Recording | undefined
}

const Meetings = createContext<List>({
  meetings: [],
  companies: [],
  phaseOf: () => undefined,
  filter: ALL_COMPANIES,
  onFilter: () => {},
  recording: undefined,
  openId: undefined,
  onOpen: () => {},
})

export function WithSidebar({
  children,
  ...list
}: List & { children: ReactNode }) {
  const [isDrawerOpen, setDrawerOpen] = useState(false)
  const hasChosen = useRef(false)
  const closeAfterChoice = () => {
    hasChosen.current = true
    setDrawerOpen(false)
  }
  return (
    <Meetings value={list}>
      <Sheet open={isDrawerOpen} onOpenChange={setDrawerOpen}>
        <div className="flex h-full">
          {!list.recording && (
            <aside className="border-border bg-surface-warm max-stack:hidden w-app-nav flex shrink-0 flex-col gap-3 border-r p-2">
              <button
                type="button"
                onClick={focusPage}
                className="bg-background text-foreground focus-visible:ring-ring/50 sr-only z-50 rounded-[var(--r-sm)] px-3 py-2 text-sm font-semibold shadow-md outline-none focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:px-3 focus:py-2 focus-visible:ring-3"
              >
                {t().sidebar.skip}
              </button>
              <Brand />
              <nav
                aria-label={t().common.meetings}
                className="-mx-2 min-h-0 flex-1 overflow-y-auto px-2 py-1"
              >
                <MeetingList />
              </nav>
              <SettingsRow />
            </aside>
          )}
          <div className="flex min-w-0 flex-1 flex-col">{children}</div>
        </div>
        <SheetContent
          side="left"
          aria-describedby={undefined}
          className="gap-0"
          onCloseAutoFocus={(event) => {
            if (!hasChosen.current) return
            hasChosen.current = false
            event.preventDefault()
            focusPage()
          }}
        >
          <SheetHeader>
            <SheetTitle>{t().common.meetings}</SheetTitle>
            <SheetClose asChild>
              <Button variant="ghost">{t().common.close}</Button>
            </SheetClose>
          </SheetHeader>
          {list.recording && (
            <div className="border-divider bg-surface-warm border-b px-4 py-2">
              <RecordingTime seconds={list.recording.status.seconds} />
            </div>
          )}
          <nav
            aria-label={t().common.meetings}
            className="min-h-0 flex-1 overflow-y-auto p-2"
          >
            <MeetingList onChosen={closeAfterChoice} />
          </nav>
          {!list.recording && (
            <div className="border-divider border-t p-2">
              <SettingsRow onChosen={closeAfterChoice} />
            </div>
          )}
        </SheetContent>
      </Sheet>
    </Meetings>
  )
}

function Brand() {
  return (
    <div className="flex min-w-0 items-center gap-2 px-1.5 py-1 text-sm">
      <BrandMark size={20} aria-hidden="true" />
      <span className="min-w-0 leading-(--lh-snug)">
        <span className="block font-semibold whitespace-nowrap">
          Artifact Share
        </span>
        <span className="text-muted-foreground block text-xs">
          {t().common.meetings}
        </span>
      </span>
    </div>
  )
}

export function MeetingBar({ children }: { children?: ReactNode }) {
  const { recording } = useContext(Meetings)
  return (
    <Bar className={children || recording ? undefined : 'stack:hidden'}>
      <DrawerButton isCrowded={children !== undefined} />
      {children}
    </Bar>
  )
}

function Bar({
  className = '',
  children,
}: {
  className?: string
  children: ReactNode
}) {
  return (
    <header
      className={`border-divider bg-background flex h-13 shrink-0 items-center gap-2 border-b px-3 ${className}`}
    >
      {children}
    </header>
  )
}

function DrawerButton({ isCrowded = false }: { isCrowded?: boolean }) {
  const { meetings, phaseOf, recording } = useContext(Meetings)
  const isFailed = meetings.some((m) => hasFailed(m, phaseOf(m)))
  const isWorking = meetings.some(
    ({ status, work }) => status.state === 'transcribing' || isBusy(work),
  )
  return (
    <SheetTrigger asChild>
      <Button
        variant="ghost"
        className={recording ? undefined : 'stack:hidden'}
      >
        <ListIcon aria-hidden="true" />
        <span className={isCrowded ? 'max-tablet:sr-only' : undefined}>
          {t().common.meetings}
        </span>
        {(isFailed || isWorking) && (
          <>
            {isFailed ? (
              <WarningCircleIcon
                className="text-destructive"
                aria-hidden="true"
              />
            ) : (
              <span
                className="bg-primary size-2 rounded-full"
                aria-hidden="true"
              />
            )}
            <span className="sr-only">
              {isFailed ? t().sidebar.hasFailed : t().sidebar.isWorking}
            </span>
          </>
        )}
      </Button>
    </SheetTrigger>
  )
}

function MeetingList({ onChosen }: { onChosen?: () => void }) {
  useTalks()
  const {
    meetings,
    companies,
    phaseOf,
    openId,
    onOpen,
    filter,
    onFilter,
    recording,
  } = useContext(Meetings)
  const hasSeveral = companies.length > 1
  const hasUnowned = meetings.some((meeting) => !ownerOf(meeting))
  const shown = meetings.filter((meeting) => isListed(meeting, filter))
  const choose = (id: OpenPage) => {
    onOpen(id)
    onChosen?.()
  }
  return (
    <div className="flex flex-col gap-4">
      {!recording && (
        <MenuRow
          icon={PlusIcon}
          label={t().sidebar.newMeeting}
          current={openId === undefined}
          onClick={() => choose(undefined)}
        />
      )}
      {hasSeveral && (
        <Select value={filter} onValueChange={onFilter}>
          <SelectTrigger
            size="sm"
            className="w-full min-w-0"
            aria-label={t().sidebar.filter}
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            <SelectItem value={ALL_COMPANIES}>
              {t().sidebar.allCompanies}
            </SelectItem>
            {hasUnowned && (
              <SelectItem value={NO_COMPANY}>
                {t().sidebar.noCompany}
              </SelectItem>
            )}
            {companies.map((company) => (
              <SelectItem key={company.id} value={company.id}>
                {companyLabel(company, companies)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {hasSeveral && recording && filter !== ALL_COMPANIES && (
        <p className="text-muted-foreground px-2 text-xs text-pretty">
          {t().sidebar.hidden}
        </p>
      )}
      {hasSeveral && shown.length === 0 && (
        <p className="text-muted-foreground px-2 text-xs">
          {t().sidebar.empty}
        </p>
      )}
      {groups(shown).map(([period, members]) => (
        <section key={period}>
          <h2 className="text-faint mb-1 px-2 text-xs font-medium">
            {t().sidebar.periods[period]}
          </h2>
          <ul className="flex flex-col gap-0.5">
            {members.map((meeting) => (
              <li key={meeting.id}>
                <MenuRow
                  flush
                  label={titleOf(meeting)}
                  detail={t().common.list([
                    factsOf(meeting, phaseOf(meeting)),
                    ...(hasSeveral && filter === ALL_COMPANIES
                      ? [ownerOf(meeting)?.name ?? t().sidebar.noCompanyInRow]
                      : []),
                  ])}
                  trailing={
                    <RowMark meeting={meeting} phase={phaseOf(meeting)} />
                  }
                  current={meeting.id === openId}
                  onClick={() => choose(meeting.id)}
                />
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  )
}

function SettingsRow({ onChosen }: { onChosen?: () => void }) {
  const { openId, onOpen } = useContext(Meetings)
  return (
    <MenuRow
      icon={GearIcon}
      label={t().settings.title}
      current={openId === 'settings'}
      onClick={() => {
        onOpen('settings')
        onChosen?.()
      }}
    />
  )
}

function RowMark({
  meeting,
  phase,
}: {
  meeting: Meeting
  phase: Phase | undefined
}) {
  const className = 'text-destructive shrink-0'
  if (meeting.status.state === 'recording')
    return (
      <RecordIcon
        size={16}
        weight="fill"
        className={className}
        aria-hidden="true"
      />
    )
  return hasFailed(meeting, phase) ? (
    <WarningCircleIcon size={16} className={className} aria-hidden="true" />
  ) : null
}

const hasFailed = ({ failure, work }: Meeting, phase: Phase | undefined) =>
  failure !== null || work.state === 'failed' || phase === 'failed'

function factsOf(meeting: Meeting, phase: Phase | undefined): string {
  const text = t().sidebar
  if (meeting.failure) return text.transcriptFailed
  switch (meeting.status.state) {
    case 'transcribed':
      if (hasFailed(meeting, phase)) return text.minutesFailed
      if (phase === 'waiting') return text.minutesWaiting
      if (talkOf(meeting.id).isUnseen)
        return talkOf(meeting.id).hasFailed ? text.replyFailed : text.replied
      if (meeting.work.state === 'revising') return text.replying
      return meeting.work.state === 'writing' || phase === 'starting'
        ? text.writing
        : listFacts(meeting)
    case 'transcribing':
      return text.transcribing(Math.round(meeting.status.progress * 100))
    case 'recording':
      return t().record.now
    case 'empty':
    case 'interrupted':
    case 'recorded':
      return text.transcriptWaiting
  }
}
