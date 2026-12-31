import { Button } from '@artifactshare/ui/button'
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
} from '@artifactshare/ui/command'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@artifactshare/ui/popover'
import { cn } from '@artifactshare/ui/utils'
import { CheckIcon, ClockCounterClockwiseIcon } from '@phosphor-icons/react'
import { useState } from 'react'

import { type Meeting, type Notes, follow } from './api'
import {
  type Access,
  companyLabel,
  isUndecided,
  ownerOf,
  sameCompany,
} from './companies'
import { searchable, startedAt, titleOf } from './format'
import { ErrorNote, Facts } from './parts'
import { t } from './i18n/text.ts'

const NONE = 'none'

export function PreviousField({
  meeting,
  meetings,
  access,
  notes,
  onScreen,
  onOpen,
  beforeChange,
  onChanged,
}: {
  meeting: Meeting
  meetings: Meeting[]
  access: Access
  notes: Notes | undefined
  onScreen?: 'shared'
  onOpen?: (id: number) => void
  beforeChange: () => Promise<void>
  onChanged: () => Promise<void>
}) {
  const [choosing, setChoosing] = useState<{ earlier: number | null }>()
  const [failed, setFailed] = useState(false)
  if (!notes) return null

  const choose = async (earlier: number | null) => {
    if (choosing || earlier === notes.follows) return
    setFailed(false)
    setChoosing({ earlier })
    try {
      await beforeChange()
      await follow(meeting.id, earlier)
      await onChanged()
    } catch (e) {
      console.error(e)
      setFailed(true)
    }
    setChoosing(undefined)
  }

  const text = t().previous
  const title = notes.title.trim()
  const chosen = choosing ? choosing.earlier : notes.follows
  const previous = meetings.find(({ id }) => id === chosen)
  const next = meetings.filter(({ follows }) => follows === meeting.id)
  const choices =
    onScreen === 'shared' && isUndecided(access)
      ? []
      : earlierThan(meeting, meetings, access)
  if (!previous && next.length === 0 && choices.length === 0) return null

  return (
    <div className="mt-2 flex flex-col gap-1">
      <div className="flex min-h-8 min-w-0 items-center gap-x-1 text-sm">
        {previous && (
          <Neighbour
            name={text.earlier}
            of={previous}
            among={title}
            onOpen={onOpen}
          />
        )}
        {choices.length > 0 && (
          <PreviousPicker
            choices={choices}
            chosen={previous?.id}
            access={access}
            isBusy={choosing !== undefined}
            onChoose={choose}
          />
        )}
      </div>
      {next.map((later) => (
        <div key={later.id} className="flex min-w-0 text-sm">
          <Neighbour
            name={text.later}
            of={later}
            among={title}
            onOpen={onOpen}
          />
        </div>
      ))}
      {previous && notes.company_of_earlier && access.own && (
        <Facts>{text.sameCompany(access.own.name)}</Facts>
      )}
      {failed && <ErrorNote>{text.failed}</ErrorNote>}
    </div>
  )
}

function earlierThan(meeting: Meeting, meetings: Meeting[], access: Access) {
  return (access.own ? sameCompany(meetings, access) : meetings).filter(
    ({ id, status }) => id < meeting.id && status.state === 'transcribed',
  )
}

function Neighbour({
  name,
  of,
  among,
  onOpen,
}: {
  name: string
  of: Meeting
  among: string
  onOpen: ((id: number) => void) | undefined
}) {
  const own = of.title.trim()
  const text =
    own && own !== among ? `${startedAt(of.id)} ${own}` : startedAt(of.id)
  return (
    <p className="text-muted-foreground flex min-w-0 whitespace-nowrap">
      {t().previous.is(
        name,
        onOpen ? (
          <button
            type="button"
            title={text}
            className="text-link focus-visible:ring-ring/50 min-w-0 truncate rounded-[var(--r-sm)] text-left underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-inset"
            onClick={() => onOpen(of.id)}
          >
            {text}
          </button>
        ) : (
          <span className="text-foreground min-w-0 truncate" title={text}>
            {text}
          </span>
        ),
      )}
    </p>
  )
}

const dateWords = (id: number) => {
  const date = new Date(id)
  return `${startedAt(id)} ${date.getMonth() + 1}/${date.getDate()}`
}

const holdsEveryWord = (_: string, search: string, words: string[] = []) => {
  const text = searchable(words.join(' '))
  return searchable(search)
    .split(/\s+/)
    .every((word) => text.includes(word))
    ? 1
    : 0
}

function PreviousPicker({
  choices,
  chosen,
  access: { known, own },
  isBusy,
  onChoose,
}: {
  choices: Meeting[]
  chosen: number | undefined
  access: Access
  isBusy: boolean
  onChoose: (earlier: number | null) => void
}) {
  const text = t().previous
  const [isOpen, setIsOpen] = useState(false)
  const [search, setSearch] = useState('')
  const followed = new Set(choices.map(({ follows }) => follows))
  const shown = search.trim()
    ? choices
    : [
        ...choices.filter(({ id }) => id === chosen),
        ...choices.filter(({ id }) => id !== chosen && !followed.has(id)),
      ]
  const pick = (earlier: number | null) => {
    setIsOpen(false)
    onChoose(earlier)
  }
  return (
    <Popover
      open={isOpen}
      onOpenChange={(open) => {
        setIsOpen(open)
        setSearch('')
      }}
    >
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          pending={isBusy}
          className={cn(
            'text-muted-foreground shrink-0 font-normal',
            chosen === undefined && '-ml-2.5',
          )}
          aria-label={chosen === undefined ? undefined : text.changeLabel}
        >
          {chosen === undefined ? (
            <>
              <ClockCounterClockwiseIcon aria-hidden="true" />
              {text.choose}{' '}
            </>
          ) : (
            text.change
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        collisionPadding={8}
        aria-label={text.choose}
        className="w-[min(26rem,calc(100vw-1rem))] p-0 transition duration-(--duration-base) ease-(--ease-out) starting:-translate-y-1 starting:opacity-0"
      >
        <Command filter={holdsEveryWord}>
          <CommandInput
            aria-label={text.search}
            placeholder={text.searchHint}
            value={search}
            onValueChange={setSearch}
          />
          <p className="text-muted-foreground border-divider border-b px-3 py-2 text-xs text-pretty">
            {text.body}
          </p>
          <CommandList label={text.list}>
            <CommandEmpty>{text.noMatch}</CommandEmpty>
            <CommandGroup>
              {shown.map((choice) => {
                const company = own ? null : ownerOf(choice)
                return (
                  <CommandItem
                    key={choice.id}
                    value={String(choice.id)}
                    keywords={[
                      titleOf(choice),
                      dateWords(choice.id),
                      company?.name ?? '',
                    ]}
                    onSelect={() => pick(choice.id)}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="line-clamp-2 break-words">
                        {choice.title.trim() || text.untitled}
                      </span>
                      {known.length > 1 && company && (
                        <span className="text-muted-foreground block truncate text-xs">
                          {companyLabel(company, known)}
                        </span>
                      )}
                    </span>
                    <span className="text-muted-foreground shrink-0 text-xs tabular-nums">
                      {startedAt(choice.id)}
                    </span>
                    <CheckIcon
                      className={cn(choice.id !== chosen && 'invisible')}
                      aria-hidden="true"
                    />
                    {choice.id === chosen && (
                      <span className="sr-only">{text.chosen}</span>
                    )}
                  </CommandItem>
                )
              })}
            </CommandGroup>
            {chosen !== undefined && !search.trim() && (
              <>
                <CommandSeparator />
                <CommandGroup>
                  <CommandItem value={NONE} onSelect={() => pick(null)}>
                    {text.none}
                  </CommandItem>
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
