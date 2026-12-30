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
import { cn } from '@artifactshare/ui/utils'
import { ListIcon, PlusIcon, WarningCircleIcon } from '@phosphor-icons/react'
import { type ReactNode, createContext, useContext, useState } from 'react'

import type { Company, Meeting } from './api'
import {
  ALL_COMPANIES,
  NO_COMPANY,
  companyLabel,
  isListed,
  ownerOf,
} from './companies'
import type { Phase } from './minutes-queue'
import { groups, listFacts, titleOf } from './format'

type List = {
  meetings: Meeting[]
  companies: Company[]
  phaseOf: (meeting: Meeting) => Phase | undefined
  openId: number | undefined
  onOpen: (id: number | undefined) => void
  filter: string
  onFilter: (id: string) => void
}

const Meetings = createContext<List>({
  meetings: [],
  companies: [],
  phaseOf: () => undefined,
  filter: ALL_COMPANIES,
  onFilter: () => {},
  openId: undefined,
  onOpen: () => {},
})

export function WithSidebar({
  children,
  ...list
}: List & { children: ReactNode }) {
  const [isDrawerOpen, setDrawerOpen] = useState(false)
  return (
    <Meetings value={list}>
      <Sheet open={isDrawerOpen} onOpenChange={setDrawerOpen}>
        <div className="flex h-full">
          <aside className="border-border bg-surface-warm max-stack:hidden w-app-nav flex shrink-0 flex-col gap-3 border-r p-2">
            <Brand />
            <nav
              aria-label="会議"
              className="-mx-2 min-h-0 flex-1 overflow-y-auto px-2 py-1"
            >
              <MeetingList />
            </nav>
          </aside>
          <div className="flex min-w-0 flex-1 flex-col">{children}</div>
        </div>
        <SheetContent
          side="left"
          aria-describedby={undefined}
          className="gap-0"
        >
          <SheetHeader>
            <SheetTitle>会議</SheetTitle>
            <SheetClose asChild>
              <Button variant="ghost">閉じる</Button>
            </SheetClose>
          </SheetHeader>
          <nav aria-label="会議" className="min-h-0 flex-1 overflow-y-auto p-2">
            <MeetingList onChosen={() => setDrawerOpen(false)} />
          </nav>
        </SheetContent>
      </Sheet>
    </Meetings>
  )
}

export function Brand() {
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
  return (
    <Bar className={children ? undefined : 'stack:hidden'}>
      <DrawerButton />
      {children}
    </Bar>
  )
}

export function Bar({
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
  const { meetings, phaseOf } = useContext(Meetings)
  const isFailed = meetings.some((m) => hasFailed(m, phaseOf(m)))
  const isBusy = meetings.some(
    ({ status, work }) =>
      status.state === 'transcribing' || work.state === 'writing',
  )
  return (
    <SheetTrigger asChild>
      <Button variant="ghost" className="stack:hidden">
        <ListIcon aria-hidden="true" />
        会議
        {(isFailed || isBusy) && (
          <>
            <span
              className={cn(
                'size-2 rounded-full',
                isFailed ? 'bg-destructive' : 'bg-primary',
              )}
              aria-hidden="true"
            />
            <span className="sr-only">
              {isFailed
                ? '文字起こしか議事録を作れなかった会議があります'
                : '文字起こし中か、議事録を作成中の会議があります'}
            </span>
          </>
        )}
      </Button>
    </SheetTrigger>
  )
}

function MeetingList({ onChosen }: { onChosen?: () => void }) {
  const { meetings, companies, phaseOf, openId, onOpen, filter, onFilter } =
    useContext(Meetings)
  const hasSeveral = companies.length > 1
  const hasUnowned = meetings.some((meeting) => !ownerOf(meeting))
  const shown = meetings.filter((meeting) => isListed(meeting, filter))
  const choose = (id: number | undefined) => {
    onOpen(id)
    onChosen?.()
  }
  return (
    <div className="flex flex-col gap-4">
      <MenuRow
        icon={PlusIcon}
        label="新しい会議"
        current={openId === undefined}
        onClick={() => choose(undefined)}
      />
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
                    hasFailed(meeting, phaseOf(meeting)) && (
                      <WarningCircleIcon
                        size={16}
                        className="text-destructive shrink-0"
                        aria-hidden="true"
                      />
                    )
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

const hasFailed = ({ failure, work }: Meeting, phase: Phase | undefined) =>
  failure !== null || work.state === 'failed' || phase === 'failed'

function factsOf(meeting: Meeting, phase: Phase | undefined): string {
  if (meeting.failure) return '文字起こし失敗'
  switch (meeting.status.state) {
    case 'transcribed':
      if (hasFailed(meeting, phase)) return '議事録を作れませんでした'
      if (phase === 'waiting') return '議事録の順番待ち'
      return meeting.work.state === 'writing' || phase === 'starting'
        ? '議事録を作成中'
        : listFacts(meeting)
    case 'transcribing':
      return `文字起こし中 ${Math.round(meeting.status.progress * 100)}%`
    case 'empty':
    case 'interrupted':
    case 'recorded':
    case 'recording':
      return '文字起こしの順番待ち'
  }
}
