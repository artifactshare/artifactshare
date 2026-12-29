import type { ReactNode } from 'react'
import { AuthorAvatar } from '~/components/app/author-avatar'
import { IconButton } from '@artifactshare/ui/icon-button'
import { Button } from '@artifactshare/ui/button'
import { useT } from '~/hooks/use-t'
import { MAX_GRANT_EMAILS } from '~/lib/grant-emails'
import { cn } from '@artifactshare/ui/utils'
import { getOwnerInitial } from '~/lib/user'
import {
  grantsHeaderClassName,
  grantsHeaderCountClassName,
  grantsHeaderTitleClassName,
  grantsInputClassName,
  grantsInputRowClassName,
  grantsLimitClassName,
  grantsListClassName,
  grantsRowBodyClassName,
  grantsRowClassName,
  grantsRowControlsClassName,
  grantsRowControlsWrapClassName,
  grantsRowMetaClassName,
  grantsRowStatusClassName,
  grantsRowSubClassName,
  grantsRowTitleClassName,
  grantsSectionClassName,
} from './grant-editor-styles'
import type {
  GrantEditorEntry,
  GrantEditorRowStatus,
} from './grant-editor-state'
import { XIcon } from '@phosphor-icons/react'
import { RecipientSuggestionInput } from './recipient-suggestion-input'
import type {
  RecipientSuggestion,
  RecipientSuggestionContext,
} from '~/lib/recipient-suggestions'
import { parseGrantEmails } from '~/lib/grant-emails'

export function GrantEditorSection({
  ariaLabel,
  children,
}: {
  ariaLabel: string
  children: ReactNode
}) {
  return (
    <section className={grantsSectionClassName} aria-label={ariaLabel}>
      {children}
    </section>
  )
}

interface GrantEditorInputProps {
  input: string
  saving: boolean
  limitReached: boolean
  onInputChange: (value: string) => void
  onCommitInput: (value?: string, chosen?: RecipientSuggestion) => void
  suggestionContext: RecipientSuggestionContext
  excludedEmails: ReadonlyArray<string>
  ownerEmail?: string | null
  note?: ReactNode
  children?: ReactNode
}

export function GrantEditorInput({
  input,
  saving,
  limitReached,
  onInputChange,
  onCommitInput,
  suggestionContext,
  excludedEmails,
  ownerEmail,
  note,
  children,
}: GrantEditorInputProps) {
  const { t } = useT()
  return (
    <>
      <div className={grantsInputRowClassName}>
        <RecipientSuggestionInput
          className={grantsInputClassName}
          value={input}
          disabled={saving || limitReached}
          context={suggestionContext}
          excludedEmails={excludedEmails}
          ownerEmail={ownerEmail}
          onChange={onInputChange}
          onCommit={onCommitInput}
          labels={{
            placeholder: t('visibilityDialog.grants.inputPlaceholder'),
            loading: t('visibilityDialog.grants.suggestions.loading'),
            empty: t('visibilityDialog.grants.suggestions.empty'),
            count: (count) =>
              t('visibilityDialog.grants.suggestions.count', { count }),
          }}
        />
        {children ? (
          <div className="order-first w-full sm:order-none sm:w-auto">
            {children}
          </div>
        ) : null}
        <Button
          type="button"
          variant="outline"
          size="default"
          disabled={
            saving ||
            limitReached ||
            parseGrantEmails(input, ownerEmail).length === 0
          }
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => onCommitInput()}
        >
          {t('visibilityDialog.grants.addButton')}
        </Button>
      </div>

      <p
        className={cn(
          grantsLimitClassName,
          limitReached ? 'text-warning' : 'text-muted-foreground',
        )}
      >
        {limitReached
          ? t('visibilityDialog.grants.limitReached', {
              limit: MAX_GRANT_EMAILS,
            })
          : t('visibilityDialog.grants.limitHelp', {
              limit: MAX_GRANT_EMAILS,
            })}
        {note ? <> {note}</> : null}
      </p>
    </>
  )
}

export function GrantEditorHeader({
  title,
  count,
}: {
  title: string
  count: string
}) {
  return (
    <div className={grantsHeaderClassName}>
      <span className={grantsHeaderTitleClassName}>{title}</span>
      <span className={grantsHeaderCountClassName}>{count}</span>
    </div>
  )
}

export function GrantEditorList({ children }: { children: ReactNode }) {
  return <ul className={grantsListClassName}>{children}</ul>
}

interface GrantEditorRowProps {
  entry: GrantEditorEntry
  saving: boolean
  canEdit: boolean
  status?: GrantEditorRowStatus
  showRole?: boolean
  badges?: ReactNode
  subtitle?: ReactNode
  onRemove: (email: string) => void
  children?: ReactNode
}

export function GrantEditorRow({
  entry,
  saving,
  canEdit,
  status,
  showRole,
  badges,
  subtitle,
  onRemove,
  children,
}: GrantEditorRowProps) {
  const { t } = useT()
  const pendingRemove = status === 'pending-remove'
  const identity = grantIdentity(entry, showRole, t)
  return (
    <li
      className={cn(
        grantsRowClassName,
        subtitle && 'flex-wrap',
        status === 'pending-add' && 'bg-link-soft',
      )}
    >
      <AuthorAvatar
        id={identity.id}
        image={identity.image}
        initial={identity.initial}
      />
      <GrantEditorRowText
        entry={entry}
        identity={identity}
        pendingRemove={pendingRemove}
        badges={badges}
        subtitle={subtitle}
      />
      <div
        className={cn(
          grantsRowControlsClassName,
          subtitle && grantsRowControlsWrapClassName,
        )}
      >
        {showRole ? (
          <div className={grantsRowMetaClassName}>{children}</div>
        ) : null}
        {status ? (
          <span
            className={cn(
              grantsRowStatusClassName,
              pendingRemove ? 'text-muted-foreground' : 'text-link',
            )}
          >
            {status === 'pending-add'
              ? t('visibilityDialog.grants.status.pendingAdd')
              : t('visibilityDialog.grants.status.pendingRemove')}
          </span>
        ) : null}
        {canEdit ? (
          <IconButton
            type="button"
            icon={XIcon}
            size="sm"
            aria-label={identity.removeLabel}
            disabled={saving}
            onClick={() => onRemove(entry.email)}
          />
        ) : null}
      </div>
    </li>
  )
}

function GrantEditorRowText({
  entry,
  identity,
  pendingRemove,
  badges,
  subtitle,
}: {
  entry: GrantEditorEntry
  identity: GrantIdentity
  pendingRemove: boolean
  badges?: ReactNode
  subtitle?: ReactNode
}) {
  const description = subtitle ?? identity.description
  return (
    <div className={grantsRowBodyClassName}>
      <div className="flex min-w-0 items-center gap-[var(--spacing-1_5)]">
        <span
          className={cn(
            grantsRowTitleClassName,
            entry.user?.name && 'font-medium',
            pendingRemove && 'text-faint line-through',
          )}
        >
          {identity.name}
        </span>
        {badges}
      </div>
      {description === null ? null : (
        <div
          className={cn(
            subtitle
              ? 'text-xs [overflow-wrap:anywhere]'
              : grantsRowSubClassName,
            entry.user ? 'text-muted-foreground' : 'text-faint',
            pendingRemove && 'text-faint line-through',
          )}
        >
          {description}
        </div>
      )}
    </div>
  )
}

interface GrantIdentity {
  id: string
  image: string | null
  initial: string
  name: string
  description: string | null
  removeLabel: string
}

function grantIdentity(
  entry: GrantEditorRowProps['entry'],
  showRole: boolean | undefined,
  t: ReturnType<typeof useT>['t'],
): GrantIdentity {
  if (entry.user?.kind === 'bot') {
    const name = entry.user.name ?? entry.email
    return {
      id: entry.user.id,
      image: null,
      initial: getOwnerInitial(entry.user.name, entry.email),
      name,
      description: null,
      removeLabel: t('visibilityDialog.grants.removeBotAria', { name }),
    }
  }
  const description = !entry.user
    ? t('visibilityDialog.grants.pending')
    : showRole
      ? entry.email
      : `${entry.email} · ${t('visibilityDialog.grants.viewer')}`
  return {
    id: entry.user?.id ?? entry.email,
    image: entry.user?.image ?? null,
    initial: getOwnerInitial(entry.user?.name ?? null, entry.email),
    name: entry.user?.name ?? entry.email,
    description,
    removeLabel: t('visibilityDialog.grants.removeAria', {
      email: entry.email,
    }),
  }
}
