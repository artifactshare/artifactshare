import type { RefObject } from 'react'
import { SubmitButton } from '~/components/form/submit-button'
import { Button } from '@artifactshare/ui/button'
import { Checkbox } from '@artifactshare/ui/checkbox'
import { DialogFooter } from '@artifactshare/ui/dialog'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@artifactshare/ui/field'
import { Input } from '@artifactshare/ui/input'
import { useCopyState } from '~/hooks/use-copy-state'
import { useT } from '~/hooks/use-t'
import { describedBy } from '~/lib/described-by'
import { buildShareableUrl } from '~/lib/share-url'
import { cn } from '@artifactshare/ui/utils'
import { dialogNoteWarnClassName } from './dialog-note-styles'
import { lockedClassName } from '@artifactshare/ui/locked-class-name'

export function VisibilityDialogActions({
  formId,
  saveRef,
  hasPendingChanges,
  saving,
  problemId,
  onCancel,
}: {
  formId: string
  saveRef: RefObject<HTMLButtonElement | null>
  hasPendingChanges: boolean
  saving: boolean
  problemId: string | undefined
  onCancel: () => void
}) {
  const { t } = useT()
  return (
    <DialogFooter className="sm:items-center">
      {hasPendingChanges ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          aria-disabled={saving || undefined}
          className={cn(lockedClassName, 'max-sm:min-h-11')}
          onClick={() => {
            if (!saving) onCancel()
          }}
        >
          {t('visibilityDialog.cancel')}
        </Button>
      ) : null}
      <SubmitButton
        ref={saveRef}
        form={formId}
        size="sm"
        className="max-sm:min-h-11"
        label={t(
          hasPendingChanges ? 'visibilityDialog.save' : 'visibilityDialog.done',
        )}
        pendingLabel={t('visibilityDialog.saving')}
        pending={saving}
        aria-describedby={problemId}
      />
    </DialogFooter>
  )
}

export function LinkVisibilityNotes({
  available,
  expired,
  suspended,
  saving,
  onRepublish,
}: {
  available: boolean
  expired: boolean
  suspended: boolean
  saving: boolean
  onRepublish: () => void
}) {
  const { t } = useT()
  return (
    <>
      <p className={dialogNoteWarnClassName}>
        {t('visibilityDialog.link.warn')}
      </p>
      <LinkVisibilityWarnings
        available={available}
        suspended={suspended}
        expired={expired}
        saving={saving}
        onRepublish={onRepublish}
      />
    </>
  )
}

export type LinkExpiryFieldMeta = { id: string; name: string; errorId: string }

export function LinkExpiryFields({
  field,
  inputRef,
  unlimitedRef,
  available,
  saving,
  date,
  minimumDate,
  maximumDate,
  unlimited,
  showUnlimited,
  notice,
  hint,
  error,
  onDateChange,
  onUnlimitedChange,
}: {
  field: LinkExpiryFieldMeta
  inputRef: RefObject<HTMLInputElement | null>
  unlimitedRef: RefObject<HTMLButtonElement | null>
  available: boolean
  saving: boolean
  date: string | null
  minimumDate: string
  maximumDate: string | undefined
  unlimited: boolean
  showUnlimited: boolean
  notice: string | undefined
  hint: string | undefined
  error: string | undefined
  onDateChange: (value: string) => void
  onUnlimitedChange: (value: boolean) => void
}) {
  const { t } = useT()
  const noticeId = `${field.id}-notice`
  const hintId = `${field.id}-hint`
  const dateError = unlimited ? undefined : error
  const unlimitedError = unlimited ? error : undefined
  return (
    <>
      <Field data-invalid={dateError ? true : undefined} className="gap-1">
        <FieldLabel htmlFor={field.id}>
          {t('visibilityDialog.link.expiry')}
        </FieldLabel>
        {notice ? (
          <p id={noticeId} className="text-warning text-sm text-pretty">
            {notice}
          </p>
        ) : null}
        <Input
          ref={inputRef}
          id={field.id}
          name={field.name}
          type="date"
          value={unlimited ? '' : (date ?? '')}
          min={minimumDate}
          max={maximumDate}
          readOnly={saving}
          disabled={unlimited || !available}
          aria-invalid={dateError ? true : undefined}
          aria-describedby={describedBy(
            notice && noticeId,
            hint && hintId,
            dateError && field.errorId,
          )}
          onChange={(event) => onDateChange(event.currentTarget.value)}
        />
        {hint ? <FieldDescription id={hintId}>{hint}</FieldDescription> : null}
        {dateError ? (
          <FieldError id={field.errorId} announce={false}>
            {dateError}
          </FieldError>
        ) : null}
      </Field>
      {showUnlimited ? (
        <UnlimitedField
          checkboxRef={unlimitedRef}
          errorId={field.errorId}
          checked={unlimited}
          available={available}
          saving={saving}
          error={unlimitedError}
          onChange={onUnlimitedChange}
        />
      ) : null}
    </>
  )
}

function UnlimitedField({
  checkboxRef,
  errorId,
  checked,
  available,
  saving,
  error,
  onChange,
}: {
  checkboxRef: RefObject<HTMLButtonElement | null>
  errorId: string
  checked: boolean
  available: boolean
  saving: boolean
  error: string | undefined
  onChange: (value: boolean) => void
}) {
  const { t } = useT()
  return (
    <Field data-invalid={error ? true : undefined} className="gap-1">
      <label className="flex items-center gap-2 text-sm">
        <Checkbox
          ref={checkboxRef}
          checked={checked}
          disabled={!available}
          aria-disabled={saving || undefined}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? errorId : undefined}
          onCheckedChange={(next) => {
            if (!saving) onChange(next === true)
          }}
        />
        {t('visibilityDialog.link.unlimited')}
      </label>
      {error ? (
        <FieldError id={errorId} announce={false}>
          {error}
        </FieldError>
      ) : null}
    </Field>
  )
}

function LinkVisibilityWarnings({
  available,
  suspended,
  expired,
  saving,
  onRepublish,
}: {
  available: boolean
  suspended: boolean
  expired: boolean
  saving: boolean
  onRepublish: () => void
}) {
  const { t } = useT()
  return (
    <>
      {!available ? (
        <p className="text-warning text-sm">
          {t('visibilityDialog.link.unavailable')}
        </p>
      ) : null}
      {suspended ? (
        <p className="border-warning/40 bg-warning-soft rounded-[var(--r-md)] border p-3 text-sm">
          {t('visibilityDialog.link.suspended')}
          {expired ? ` ${t('visibilityDialog.link.expired')}` : null}
        </p>
      ) : null}
      {expired && !suspended ? (
        <div className="border-warning/40 bg-warning-soft flex flex-col gap-2 rounded-[var(--r-md)] border p-3 text-sm">
          <span>{t('visibilityDialog.link.expired')}</span>
          {available ? (
            <Button
              type="button"
              variant="outline"
              size="sm"
              aria-disabled={saving || undefined}
              className={lockedClassName}
              onClick={() => {
                if (!saving) onRepublish()
              }}
            >
              {t('visibilityDialog.link.republish')}
            </Button>
          ) : null}
        </div>
      ) : null}
    </>
  )
}

export function LinkCopyActions({ shareableId }: { shareableId: string }) {
  const { t } = useT()
  const url = buildShareableUrl(shareableId, 'link')
  const { state, copy } = useCopyState(url)
  return (
    <div className="flex flex-col gap-2">
      <div className="border-border bg-muted max-phone:flex-col max-phone:items-stretch flex items-center gap-2 rounded-[var(--r-md)] border p-2">
        <Input
          value={url}
          readOnly
          aria-label={t('visibilityDialog.link.urlLabel')}
          className="text-muted-foreground flex-1 text-sm"
          onFocus={(event) => event.currentTarget.select()}
          onClick={(event) => event.currentTarget.select()}
        />
        <Button type="button" size="sm" onClick={copy}>
          <span className="grid">
            {(
              [
                ['idle', 'visibilityDialog.link.copyButton'],
                ['copied', 'visibilityDialog.link.copied'],
                ['failed', 'visibilityDialog.link.copyFailedButton'],
              ] as const
            ).map(([shown, key]) => (
              <span
                key={shown}
                aria-hidden={shown === state ? undefined : true}
                className={cn(
                  'col-start-1 row-start-1',
                  shown !== state && 'invisible',
                )}
              >
                {t(key)}
              </span>
            ))}
          </span>
        </Button>
      </div>
      <p role="status" className="sr-only" data-copy-status>
        {state === 'idle'
          ? ''
          : state === 'copied'
            ? t('visibilityDialog.link.copied')
            : t('visibilityDialog.link.copyFailed')}
      </p>
      <Button variant="outline" size="sm" asChild>
        <a target="_blank" rel="noopener noreferrer" href={url}>
          {t('visibilityDialog.link.openAsRecipient')}
        </a>
      </Button>
    </div>
  )
}
