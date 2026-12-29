import { useId, useState } from 'react'
import { useFetcher, useLocation } from 'react-router'
import { BotBadge } from '~/components/app/user-kind-badge'
import { Field, FieldLabel } from '@artifactshare/ui/field'
import { Input } from '@artifactshare/ui/input'
import { Label } from '@artifactshare/ui/label'
import { RadioGroup, RadioGroupItem } from '@artifactshare/ui/radio-group'
import { useDebouncedRequest } from '~/hooks/use-debounced-request'
import { useT } from '~/hooks/use-t'
import {
  isSessionExpired,
  useSignInOnSessionExpired,
  type SessionExpired,
} from '~/lib/session-expired'
import { displayName, type RecipientSearchData } from '~/lib/team-management'
import type { TKey } from '~/i18n/messages'

export const NO_ASSET_TRANSFER = 'none'

interface RecipientPickerProps {
  labelKey?: TKey
  excludeUserId: string
  botUserId?: string
  skill?: { id: string; role: 'maintainer' | 'owner' }
  currentUser: { id: string; name: string | null; email: string } | null
  value: string
  onChange: (userId: string) => void
  disabled: boolean
  allowNone: boolean
}

export function RecipientPicker({
  labelKey = 'team.members.assetTransfer.recipient',
  excludeUserId,
  botUserId,
  skill,
  currentUser,
  value,
  onChange,
  disabled,
  allowNone,
}: RecipientPickerProps) {
  const { t } = useT()
  const idPrefix = useId()
  const [query, setQuery] = useState('')
  const trimmed = query.trim()
  const fetcher = useFetcher<RecipientSearchData | SessionExpired>()
  const { load } = fetcher
  const [openedOn] = useState(useLocation().key)
  useSignInOnSessionExpired(fetcher.data, openedOn)

  const params = new URLSearchParams({ q: trimmed, exclude: excludeUserId })
  if (botUserId) params.set('bot', botUserId)
  if (skill) {
    params.set('skill', skill.id)
    params.set('skill_role', skill.role)
  }
  const href = `/settings/recipients?${params}`
  useDebouncedRequest(href, 250, () => load(href))

  const { data, results, failed, loading, noResults, truncated } =
    recipientSearchState(
      isSessionExpired(fetcher.data) ? undefined : fetcher.data,
      fetcher.state,
      trimmed,
    )
  const [picked, setPicked] = useState<{ id: string; label: string } | null>(
    null,
  )
  const pinnedPick =
    picked !== null &&
    picked.id === value &&
    !results.some((recipient) => recipient.id === picked.id)
      ? picked
      : null

  return (
    <Field>
      <FieldLabel htmlFor={`${idPrefix}-search`}>{t(labelKey)}</FieldLabel>
      <Input
        id={`${idPrefix}-search`}
        type="search"
        value={query}
        onChange={(event) => setQuery(event.target.value)}
        placeholder={t('team.members.assetTransfer.searchPlaceholder')}
        disabled={disabled}
      />
      <RadioGroup
        value={value}
        onValueChange={(userId) => {
          const match = results.find((recipient) => recipient.id === userId)
          setPicked(match ? { id: userId, label: displayName(match) } : null)
          onChange(userId)
        }}
        disabled={disabled}
        className="gap-[var(--spacing-2)]"
      >
        <SelfOption idPrefix={idPrefix} currentUser={currentUser} />
        {allowNone ? (
          <RecipientOption
            id={`${idPrefix}-none`}
            value={NO_ASSET_TRANSFER}
            label={t('team.members.assetTransfer.none')}
          />
        ) : null}
        {pinnedPick ? (
          <RecipientOption
            id={`${idPrefix}-picked`}
            value={pinnedPick.id}
            label={pinnedPick.label}
          />
        ) : null}
        <div className="flex max-h-40 flex-col gap-[var(--spacing-2)] overflow-y-auto">
          {results.map((recipient) => (
            <RecipientOption
              key={recipient.id}
              id={`${idPrefix}-${recipient.id}`}
              value={recipient.id}
              label={displayName(recipient)}
              detail={recipient.name ? recipient.email : undefined}
              bot={recipient.kind === 'bot'}
            />
          ))}
        </div>
      </RadioGroup>
      {loading ? (
        <p className="text-muted-foreground text-xs">
          {t('team.members.assetTransfer.loading')}
        </p>
      ) : null}
      {failed ? (
        <p className="text-destructive text-xs" role="alert">
          {t('team.members.assetTransfer.error')}
        </p>
      ) : null}
      {noResults ? (
        <p className="text-muted-foreground text-xs">
          {t('team.members.assetTransfer.noResults')}
        </p>
      ) : null}
      {truncated ? (
        <p className="text-muted-foreground text-xs">
          {t('team.members.assetTransfer.more', {
            count: data?.recipients.length ?? 0,
            total: data?.total ?? 0,
          })}
        </p>
      ) : null}
    </Field>
  )
}

function RecipientOption({
  id,
  value,
  label,
  detail,
  bot = false,
}: {
  id: string
  value: string
  label: string
  detail?: string
  bot?: boolean
}) {
  return (
    <div className="flex min-w-0 items-center gap-[var(--spacing-2)]">
      <RadioGroupItem id={id} value={value} />
      <Label htmlFor={id} className="min-w-0 flex-1 font-normal">
        <span className="max-w-full shrink-0 truncate">{label}</span>
        {bot ? (
          <BotBadge />
        ) : detail ? (
          <span className="text-muted-foreground ml-[var(--spacing-1)] truncate text-xs">
            {detail}
          </span>
        ) : null}
      </Label>
    </div>
  )
}

function SelfOption({
  idPrefix,
  currentUser,
}: {
  idPrefix: string
  currentUser: RecipientPickerProps['currentUser']
}) {
  const { t } = useT()
  if (!currentUser) return null
  return (
    <RecipientOption
      id={`${idPrefix}-self`}
      value={currentUser.id}
      label={t('team.members.assetTransfer.self', {
        name: displayName(currentUser),
      })}
    />
  )
}

function recipientSearchState(
  response: RecipientSearchData | undefined,
  state: string,
  query: string,
) {
  const data = response?.query === query ? response : undefined
  const results = data?.recipients ?? []
  const failed = data?.failed === true
  const loading = !failed && (data === undefined || state !== 'idle')
  const noResults = !loading && !failed && query !== '' && results.length === 0
  const truncated =
    !failed && data !== undefined && data.total > data.recipients.length
  return { data, results, failed, loading, noResults, truncated }
}
