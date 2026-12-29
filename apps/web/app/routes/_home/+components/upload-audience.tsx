import { useId, type ReactNode, type Ref } from 'react'
import { CaretDownIcon, XIcon } from '@phosphor-icons/react'
import { AuthorAvatar } from '~/components/app/author-avatar'
import { grantsInputClassName } from '~/components/app/grant-editor-styles'
import { IconButton } from '@artifactshare/ui/icon-button'
import { RecipientSuggestionInput } from '~/components/app/recipient-suggestion-input'
import {
  VisibilityGlyph,
  VisibilityIcon,
} from '~/components/app/visibility-chip'
import { Button } from '@artifactshare/ui/button'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@artifactshare/ui/popover'
import { RadioGroup, RadioGroupItem } from '@artifactshare/ui/radio-group'
import { useT } from '~/hooks/use-t'
import { MAX_GRANT_EMAILS, parseGrantEmails } from '~/lib/grant-emails'
import type { Translator } from '~/lib/i18n'
import { lockedClassName } from '@artifactshare/ui/locked-class-name'
import type {
  EditableVisibility,
  ProjectBaseVisibility,
} from '~/lib/shareable-types'
import type { UserInfo } from '~/lib/user'
import { cn } from '@artifactshare/ui/utils'
import type { UploadDialogAction } from './upload-artifact-dialog-state'

function shownAs(
  visibility: EditableVisibility,
  projectBase: ProjectBaseVisibility | null,
) {
  return visibility === 'project' && projectBase === 'workspace'
    ? 'workspace'
    : visibility
}

function audienceLabel(
  visibility: EditableVisibility,
  people: number,
  t: Translator['t'],
) {
  if (visibility === 'link' || visibility === 'project')
    return t(`upload.audience.${visibility}`)
  if (visibility !== 'private') return t(`upload.visibility.${visibility}`)
  return people === 0
    ? t('upload.audience.onlyMe')
    : t('upload.audience.meAnd', { n: people })
}

export function UploadAudience({
  ref,
  describedBy,
  visibility,
  availableVisibilities,
  linkSharingAvailable,
  projectBase,
  grantEmails,
  grantInput,
  locked,
  user,
  note,
  dispatch,
}: {
  ref: Ref<HTMLButtonElement>
  describedBy?: string
  visibility: EditableVisibility
  availableVisibilities: ReadonlyArray<EditableVisibility>
  linkSharingAvailable: boolean
  projectBase: ProjectBaseVisibility | null
  grantEmails: ReadonlyArray<string>
  grantInput: string
  locked: boolean
  user: UserInfo
  note: ReactNode
  dispatch: (action: UploadDialogAction) => void
}) {
  const { t } = useT()
  const id = useId()
  const current = shownAs(visibility, projectBase)
  const label = audienceLabel(current, grantEmails.length, t)
  return (
    <Popover
      onOpenChange={(open) => {
        if (!open && parseGrantEmails(grantInput, user.email).length > 0)
          dispatch({ type: 'grant-input-committed', user })
      }}
    >
      <PopoverTrigger asChild>
        <Button
          ref={ref}
          type="button"
          variant="ghost"
          disabled={locked}
          aria-describedby={describedBy}
          aria-label={`${t('upload.visibility.label')}: ${label}`}
          className={cn(lockedClassName, 'max-nav:h-11 min-w-0 shrink')}
        >
          <VisibilityIcon visibility={current} />
          <span className="truncate">{label}</span>
          <CaretDownIcon
            aria-hidden="true"
            className="text-muted-foreground size-3"
          />
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="top"
        align="end"
        sideOffset={17}
        collisionPadding={12}
        className="max-h-(--radix-popover-content-available-height) w-88 max-w-(--radix-popover-content-available-width) overflow-y-auto rounded-lg p-1.5"
        aria-label={t('upload.visibility.label')}
      >
        <RadioGroup
          className="grid-cols-[minmax(0,1fr)] gap-0"
          aria-label={t('upload.visibility.label')}
          value={visibility}
          onValueChange={(value) =>
            dispatch({
              type: 'visibility-selected',
              visibility: value as EditableVisibility,
            })
          }
        >
          {availableVisibilities.map((value) => {
            const unavailable = value === 'link' && !linkSharingAvailable
            const selected = value === visibility
            const shown = shownAs(value, projectBase)
            return (
              <div key={value}>
                <label
                  htmlFor={`${id}-${value}`}
                  className={cn(
                    'flex min-h-11 items-center gap-3 rounded-md px-2 py-1.5',
                    unavailable
                      ? 'cursor-not-allowed'
                      : 'hover:bg-muted cursor-pointer',
                  )}
                >
                  <span
                    className={cn('flex shrink-0', unavailable && 'opacity-50')}
                  >
                    <VisibilityGlyph visibility={shown} />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span
                      className={cn(
                        'block text-sm font-medium',
                        unavailable && 'text-muted-foreground',
                      )}
                    >
                      {value === 'private'
                        ? t('upload.audience.private')
                        : t(`upload.visibility.${shown}`)}
                    </span>
                    {unavailable ? (
                      <span className="text-muted-foreground mt-0.5 block text-xs">
                        {t('upload.visibility.link.unavailable')}
                      </span>
                    ) : null}
                  </span>
                  <RadioGroupItem
                    id={`${id}-${value}`}
                    value={value}
                    disabled={unavailable}
                    className="disabled:[--input:var(--muted-foreground)]"
                  />
                </label>
                {selected && value === 'private' ? (
                  <People
                    emails={grantEmails}
                    input={grantInput}
                    user={user}
                    dispatch={dispatch}
                  />
                ) : null}
                {selected && value === 'project' && note ? (
                  <div className="pt-1 pr-2 pb-2 pl-12">{note}</div>
                ) : null}
              </div>
            )
          })}
        </RadioGroup>
      </PopoverContent>
    </Popover>
  )
}

function People({
  emails,
  input,
  user,
  dispatch,
}: {
  emails: ReadonlyArray<string>
  input: string
  user: UserInfo
  dispatch: (action: UploadDialogAction) => void
}) {
  const { t } = useT()
  const full = emails.length >= MAX_GRANT_EMAILS
  const commit = (value?: string) =>
    dispatch({ type: 'grant-input-committed', user, value })
  return (
    <div className="pt-1 pr-2 pb-2 pl-12">
      <div className="flex gap-2">
        <RecipientSuggestionInput
          className={cn(grantsInputClassName, 'max-nav:h-11 max-nav:text-base')}
          value={input}
          disabled={full}
          context={{ kind: 'upload' }}
          excludedEmails={emails}
          ownerEmail={user.email}
          onChange={(value) => dispatch({ type: 'grant-input-changed', value })}
          onCommit={commit}
          labels={{
            placeholder: t('upload.audience.placeholder'),
            loading: t('visibilityDialog.grants.suggestions.loading'),
            empty: t('visibilityDialog.grants.suggestions.empty'),
            count: (count) =>
              t('visibilityDialog.grants.suggestions.count', { count }),
          }}
        />
        <Button
          type="button"
          variant="outline"
          className="max-nav:h-11"
          disabled={full || parseGrantEmails(input, user.email).length === 0}
          onMouseDown={(event) => event.preventDefault()}
          onClick={() => commit()}
        >
          {t('visibilityDialog.grants.addButton')}
        </Button>
      </div>
      {full ? (
        <p className="text-warning mt-2 text-xs">
          {t('visibilityDialog.grants.limitReached', {
            limit: MAX_GRANT_EMAILS,
          })}
        </p>
      ) : null}
      {emails.length > 0 ? (
        <ul className="mt-2 max-h-36 overflow-y-auto">
          {emails.map((email) => (
            <li
              key={email}
              className="max-nav:h-11 flex h-9 items-center gap-2"
            >
              <AuthorAvatar id={email} image={null} initial={email.charAt(0)} />
              <span className="min-w-0 flex-1 truncate text-sm">{email}</span>
              <IconButton
                type="button"
                icon={XIcon}
                size="sm"
                className="max-nav:-mr-3.5 max-nav:size-11 -mr-1.5"
                aria-label={t('visibilityDialog.grants.removeAria', { email })}
                onClick={() => dispatch({ type: 'grant-email-removed', email })}
              />
            </li>
          ))}
        </ul>
      ) : null}
    </div>
  )
}
