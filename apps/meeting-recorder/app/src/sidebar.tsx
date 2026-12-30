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
                会議の一覧を飛ばす
              </button>
              <Brand />
              <nav
                aria-label="会議"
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
            <SheetTitle>会議</SheetTitle>
            <SheetClose asChild>
              <Button variant="ghost">閉じる</Button>
            </SheetClose>
          </SheetHeader>
          {list.recording && (
            <div className="border-divider bg-surface-warm border-b px-4 py-2">
              <RecordingTime seconds={list.recording.status.seconds} />
            </div>
          )}
          <nav aria-label="会議" className="min-h-0 flex-1 overflow-y-auto p-2">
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
        <span className="text-muted-foreground block text-xs">会議</span>
      </span>
    </div>
  )
}

export function MeetingBar({ children }: { children?: ReactNode }) {
  const { recording } = useContext(Meetings)
  return (
    <Bar className={children || recording ? undefined : 'stack:hidden'}>
      <DrawerButton />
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

function DrawerButton() {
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
        会議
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
              {isFailed
                ? '文字起こしや議事録の作成ができなかった会議があります'
                : '文字起こし中、または議事録を作成中の会議があります'}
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
          label="新しい会議"
          current={openId === undefined}
          onClick={() => choose(undefined)}
        />
      )}
      {hasSeveral && (
        <Select value={filter} onValueChange={onFilter}>
          <SelectTrigger
            size="sm"
            className="w-full min-w-0"
            aria-label="会社で絞り込む"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent position="popper" align="start">
            <SelectItem value={ALL_COMPANIES}>すべての会社</SelectItem>
            {hasUnowned && (
              <SelectItem value={NO_COMPANY}>会社が未設定</SelectItem>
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
          画面共有で見えないように、ほかの会社の会議を隠しています
        </p>
      )}
      {hasSeveral && shown.length === 0 && (
        <p className="text-muted-foreground px-2 text-xs">
          この会社の会議はまだありません
        </p>
      )}
      {groups(shown).map(([name, members]) => (
        <section key={name}>
          <h2 className="text-faint mb-1 px-2 text-xs font-medium">{name}</h2>
          <ul className="flex flex-col gap-0.5">
            {members.map((meeting) => (
              <li key={meeting.id}>
                <MenuRow
                  flush
                  label={titleOf(meeting)}
                  detail={[
                    factsOf(meeting, phaseOf(meeting)),
                    hasSeveral &&
                      filter === ALL_COMPANIES &&
                      (ownerOf(meeting)?.name ?? '会社が未設定'),
                  ]
                    .filter(Boolean)
                    .join('、')}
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
      label="設定"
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
  if (meeting.failure) return '文字起こしできませんでした'
  switch (meeting.status.state) {
    case 'transcribed':
      if (hasFailed(meeting, phase)) return '議事録を作れませんでした'
      if (phase === 'waiting') return '議事録の順番待ち'
      if (talkOf(meeting.id).isUnseen)
        return talkOf(meeting.id).hasFailed
          ? 'AI の返事を受け取れませんでした'
          : 'AI の返事があります'
      if (meeting.work.state === 'revising') return 'AI が返事を書いています'
      return meeting.work.state === 'writing' || phase === 'starting'
        ? '議事録を作成中'
        : listFacts(meeting)
    case 'transcribing':
      return `文字起こし中 ${Math.round(meeting.status.progress * 100)}%`
    case 'recording':
      return '録音中'
    case 'empty':
    case 'interrupted':
    case 'recorded':
      return '文字起こしの順番待ち'
  }
}
