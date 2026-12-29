import { responseJson } from '~/lib/response-json'
import type { RecipientCandidatesResponse } from '~/services/recipient-suggestions.server'
import { useId, useRef, useState, type KeyboardEvent } from 'react'
import { Popover as PopoverPrimitive } from 'radix-ui'
import { AuthorAvatar } from '~/components/app/author-avatar'
import { useAdjustOnChange } from '~/hooks/use-adjust-on-change'
import { useDebouncedRequest } from '~/hooks/use-debounced-request'
import { parseGrantEmails } from '~/lib/grant-emails'
import {
  isRecipientSuggestionQuery,
  recipientSuggestionName,
  type RecipientSuggestion,
  type RecipientSuggestionContext,
} from '~/lib/recipient-suggestions'
import { getOwnerInitial } from '~/lib/user'
import { cn } from '@artifactshare/ui/utils'
import { BotBadge } from '~/components/app/user-kind-badge'

type SearchState =
  | { status: 'idle'; candidates: RecipientSuggestion[] }
  | { status: 'loading'; candidates: RecipientSuggestion[] }
  | { status: 'ready'; candidates: RecipientSuggestion[] }
  | { status: 'error'; candidates: RecipientSuggestion[] }

export function RecipientSuggestionInput({
  className,
  value,
  disabled,
  context,
  excludedEmails,
  ownerEmail,
  onChange,
  onCommit,
  labels,
}: {
  className?: string
  value: string
  disabled: boolean
  context: RecipientSuggestionContext
  excludedEmails: ReadonlyArray<string>
  ownerEmail?: string | null
  onChange: (value: string) => void
  onCommit: (value?: string, chosen?: RecipientSuggestion) => void
  labels: {
    placeholder: string
    loading: string
    empty: string
    count: (count: number) => string
  }
}) {
  const listId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const [focused, setFocused] = useState(false)
  const [dismissedQuery, setDismissedQuery] = useState<string | null>(null)
  const contextKind = context.kind
  const contextId = context.kind === 'upload' ? null : context.id
  const requestBody = JSON.stringify({
    query: value,
    pendingEmails: excludedEmails,
    context:
      contextKind === 'upload'
        ? { kind: 'upload' }
        : { kind: contextKind, id: contextId },
  })
  const qualified = isRecipientSuggestionQuery(value)
  const { search, setSearch, active, setActive } = useRecipientSearch(
    requestBody,
    qualified,
    disabled,
  )
  const open =
    focused &&
    qualified &&
    (search.status === 'loading' || search.status === 'ready') &&
    dismissedQuery !== value

  const choose = (candidate: RecipientSuggestion) => {
    setSearch({ status: 'idle', candidates: [] })
    setActive(-1)
    onCommit(candidate.email, candidate)
    requestAnimationFrame(() => inputRef.current?.focus())
  }

  const validEmailInput = parseGrantEmails(value, ownerEmail).length > 0
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === 'ArrowDown' && open) {
      event.preventDefault()
      setActive((current) =>
        Math.min(search.candidates.length - 1, current + 1),
      )
      return
    }
    if (event.key === 'ArrowUp' && open) {
      event.preventDefault()
      setActive((current) => Math.max(0, current - 1))
      return
    }
    if (
      event.key === 'Enter' &&
      open &&
      active >= 0 &&
      search.candidates[active]
    ) {
      event.preventDefault()
      choose(search.candidates[active])
      return
    }
    if (event.key === 'Escape' && open) {
      event.preventDefault()
      event.stopPropagation()
      setDismissedQuery(value)
      setActive(-1)
      return
    }
    if (
      validEmailInput &&
      (event.key === 'Enter' || event.key === ',' || event.key === ' ')
    ) {
      event.preventDefault()
      onCommit()
    }
  }

  return (
    <PopoverPrimitive.Root open={open} modal={false}>
      <PopoverPrimitive.Anchor asChild>
        <input
          ref={inputRef}
          type="text"
          className={className}
          role="combobox"
          aria-label={labels.placeholder}
          aria-expanded={open}
          aria-controls={open ? listId : undefined}
          aria-activedescendant={
            open && active >= 0 ? `${listId}-${active}` : undefined
          }
          aria-autocomplete="list"
          placeholder={labels.placeholder}
          value={value}
          disabled={disabled}
          onFocus={() => {
            setFocused(true)
            setDismissedQuery(null)
          }}
          onChange={(event) => {
            setDismissedQuery(null)
            onChange(event.currentTarget.value)
          }}
          onBlur={() => {
            setFocused(false)
            if (validEmailInput) onCommit()
          }}
          onKeyDown={handleKeyDown}
        />
      </PopoverPrimitive.Anchor>
      <PopoverPrimitive.Portal>
        <PopoverPrimitive.Content
          side="bottom"
          align="start"
          sideOffset={4}
          collisionPadding={12}
          avoidCollisions
          onOpenAutoFocus={(event) => event.preventDefault()}
          onCloseAutoFocus={(event) => event.preventDefault()}
          className="border-border bg-popover text-popover-foreground z-60 w-[var(--radix-popover-trigger-width)] min-w-64 overflow-hidden rounded-[var(--r-md)] border shadow-lg"
        >
          <div
            id={listId}
            role="listbox"
            className="max-h-72 overflow-y-auto p-1 max-sm:max-h-48"
          >
            {search.status === 'loading' ? (
              <p className="text-muted-foreground px-3 py-2 text-sm">
                {labels.loading}
              </p>
            ) : search.status === 'ready' && search.candidates.length === 0 ? (
              <p className="text-muted-foreground px-3 py-2 text-sm">
                {labels.empty}
              </p>
            ) : (
              search.candidates.map((candidate, index) => (
                <button
                  key={candidate.email}
                  id={`${listId}-${index}`}
                  type="button"
                  role="option"
                  aria-selected={index === active}
                  tabIndex={-1}
                  className={cn(
                    'flex min-h-11 w-full items-center gap-2 rounded-[var(--r-sm)] px-2 py-1.5 text-left outline-none',
                    index === active && 'bg-muted',
                  )}
                  onPointerMove={() => setActive(index)}
                  onPointerDown={(event) => event.preventDefault()}
                  onClick={() => choose(candidate)}
                >
                  <RecipientSuggestionIdentity candidate={candidate} />
                </button>
              ))
            )}
          </div>
        </PopoverPrimitive.Content>
      </PopoverPrimitive.Portal>
      <span className="sr-only" aria-live="polite">
        {search.status === 'loading'
          ? labels.loading
          : search.status === 'ready'
            ? labels.count(search.candidates.length)
            : ''}
      </span>
    </PopoverPrimitive.Root>
  )
}

function useRecipientSearch(
  body: string,
  qualified: boolean,
  disabled: boolean,
) {
  const enabled = qualified && !disabled
  const requestKey = enabled ? body : null
  const [search, setSearch] = useState<SearchState>({
    status: enabled ? 'loading' : 'idle',
    candidates: [],
  })
  const [active, setActive] = useState(-1)
  useAdjustOnChange(requestKey, (key) => {
    setSearch({ status: key === null ? 'idle' : 'loading', candidates: [] })
    setActive(-1)
  })
  useDebouncedRequest(
    requestKey,
    200,
    (signal) =>
      fetch('/api/share-recipient-candidates', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body,
        signal,
      }).then(async (response) => {
        if (!response.ok) throw new Error('recipient suggestion failed')
        return await responseJson<RecipientCandidatesResponse>(response)
      }),
    {
      onResult: ({ candidates }) => {
        setSearch({ status: 'ready', candidates })
        setActive(candidates.length > 0 ? 0 : -1)
      },
      onError: () => {
        setSearch({ status: 'error', candidates: [] })
        setActive(-1)
      },
    },
  )
  return { search, setSearch, active, setActive }
}

function RecipientSuggestionIdentity({
  candidate,
}: {
  candidate: RecipientSuggestion
}) {
  const name = recipientSuggestionName(candidate)
  const bot = candidate.kind === 'bot'
  return (
    <>
      <AuthorAvatar
        id={bot ? candidate.userId : (candidate.user?.id ?? candidate.email)}
        image={bot ? null : (candidate.user?.image ?? null)}
        initial={getOwnerInitial(name, candidate.email)}
      />
      <span className="min-w-0 flex-1">
        <span className="flex min-w-0 items-center gap-[var(--spacing-2)]">
          <span className="min-w-0 truncate text-sm font-medium">{name}</span>
          {bot ? <BotBadge /> : null}
        </span>
        {!bot && (candidate.user?.name || candidate.displayName) ? (
          <RecipientEmail email={candidate.email} />
        ) : null}
      </span>
    </>
  )
}

function RecipientEmail({ email }: { email: string }) {
  const at = email.lastIndexOf('@')
  if (at <= 0) {
    return (
      <span className="text-muted-foreground block truncate text-xs">
        {email}
      </span>
    )
  }
  return (
    <span className="text-muted-foreground flex min-w-0 text-xs">
      <span className="min-w-0 overflow-hidden text-ellipsis whitespace-nowrap">
        {email.slice(0, at)}
      </span>
      <span className="shrink-0">{email.slice(at)}</span>
    </span>
  )
}
