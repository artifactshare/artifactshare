import {
  type KeyboardEvent,
  type RefObject,
  useId,
  useRef,
  useState,
} from 'react'
// react-doctor-disable-next-line react-doctor/no-flush-sync -- a failed save renders its reason before focus moves to Save, so Save is read with it
import { flushSync } from 'react-dom'
import type { FormError } from '@conform-to/react/future'
import { useRevalidator } from 'react-router'
import { CheckIcon } from '@phosphor-icons/react'
import { FormProblem } from '~/components/form/form-problem'
import { SubmitButton } from '~/components/form/submit-button'
import {
  AlertDialog,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@artifactshare/ui/alert-dialog'
import { Button } from '@artifactshare/ui/button'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@artifactshare/ui/field'
import { Input } from '@artifactshare/ui/input'
import { RadioGroup, RadioGroupItem } from '@artifactshare/ui/radio-group'
import { useProblemFocus } from '~/hooks/use-problem-focus'
import { useClientSubmitLock } from '~/hooks/use-submit-lock'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { describedBy } from '~/lib/described-by'
import { useForm } from '~/lib/forms'
import { cn } from '@artifactshare/ui/utils'
import { retentionSummary } from './retention-copy'
import {
  RETENTION_CHANGED,
  type RetentionMode,
  type RetentionPreview,
  type RetentionReply,
  proposedRetention,
  retentionError,
  retentionFormSchema,
  saveRetention,
} from './retention-request'
import { lockedClassName } from '@artifactshare/ui/locked-class-name'

type Problem = ReturnType<typeof useProblemFocus>

type Draft = { mode: RetentionMode; count: string }

export function RetentionEditor({
  artifactId,
  retainVersions,
  versionCount = 1,
  publisherManaged,
  extraProtectedCurrentVersion,
  onPendingChange,
}: {
  artifactId: string
  publisherManaged?: boolean
  extraProtectedCurrentVersion?: boolean
  retainVersions: number | null
  versionCount?: number
  onPendingChange?: (pending: boolean) => void
}) {
  const { t } = useT()
  const id = useId()
  const problem = useProblemFocus()
  const toggleRef = useRef<HTMLButtonElement>(null)
  const [expanded, setExpanded] = useState(false)
  const [pending, setPending] = useState(false)
  const [round, setRound] = useState(0)
  const [draft, setDraft] = useState<Draft | null>(null)
  const [saved, setSaved] = useState(false)
  const formId = `${id}-editor`
  const summaryId = `${id}-summary`
  const focusToggle = () => toggleRef.current?.focus()
  const collapse = ({ discard }: { discard: boolean }) => {
    focusToggle()
    setExpanded(false)
    problem.clear()
    setRound((current) => current + 1)
    if (discard) setDraft(null)
  }
  const changePending = (next: boolean) => {
    setPending(next)
    onPendingChange?.(next)
  }
  return (
    <div
      className="flex flex-col gap-3"
      data-retention-editor={expanded ? 'open' : undefined}
      onKeyDown={(event: KeyboardEvent<HTMLDivElement>) => {
        if (event.key !== 'Escape' || !expanded) return
        if (!event.currentTarget.contains(event.target as Node)) return
        event.preventDefault()
        if (!pending) collapse({ discard: false })
      }}
    >
      <div className="flex items-center justify-between gap-2">
        <p
          id={summaryId}
          className={cn(
            'text-muted-foreground min-w-0 text-sm',
            !publisherManaged && 'truncate',
          )}
        >
          {retentionSummary(
            retainVersions,
            publisherManaged,
            t,
            extraProtectedCurrentVersion,
          )}
        </p>
        <span
          role="status"
          data-retention-saved
          className="text-success ms-auto flex shrink-0 items-center gap-1 text-xs"
        >
          {saved ? (
            <>
              <CheckIcon aria-hidden="true" className="size-3.5" />
              {t('vw.retentionSaved')}
            </>
          ) : null}
        </span>
        <Button
          data-retention-change
          ref={toggleRef}
          type="button"
          variant="ghost"
          className={cn('shrink-0', lockedClassName)}
          aria-label={t('vw.retentionChangeLabel')}
          aria-describedby={summaryId}
          aria-expanded={expanded}
          aria-controls={formId}
          aria-disabled={pending || undefined}
          onClick={() => {
            if (pending) return
            setSaved(false)
            if (expanded) return collapse({ discard: false })
            problem.clear()
            flushSync(() => setExpanded(true))
            const form = document.getElementById(formId)
            form?.scrollIntoView({ block: 'nearest' })
            form
              ?.querySelector('[data-retention-save]')
              ?.scrollIntoView({ block: 'nearest' })
          }}
        >
          {t('vw.retentionChange')}
        </Button>
      </div>
      <p role="status" className="sr-only" data-retention-status>
        {problem.announcement}
      </p>
      <RetentionForm
        key={round}
        formId={formId}
        artifactId={artifactId}
        retainVersions={retainVersions}
        versionCount={versionCount}
        publisherManaged={publisherManaged}
        hidden={!expanded}
        pending={pending}
        problem={problem}
        draft={draft}
        onDraftChange={setDraft}
        onPendingChange={changePending}
        onCancel={() => collapse({ discard: true })}
        onUnchanged={() => collapse({ discard: true })}
        onSaved={() => {
          collapse({ discard: true })
          setSaved(true)
        }}
        onFocusToggle={focusToggle}
      />
    </div>
  )
}

type ReplyHandlers = {
  update: (result: { error: Partial<FormError<TKey[]>> }) => void
  showPreview: (preview: RetentionPreview | null) => void
  saved: () => void
  explain: (key: TKey) => void
  explainInConfirmation: (key: TKey) => void
}

function settleReply(
  reply: RetentionReply,
  confirmed: RetentionPreview | null,
  { update, showPreview, saved, explain, explainInConfirmation }: ReplyHandlers,
) {
  if (reply.kind === 'saved') {
    showPreview(null)
    return saved()
  }
  if (reply.kind === 'preview' && reply.count > 0) {
    if (confirmed) {
      update({ error: RETENTION_CHANGED })
      explainInConfirmation('vw.retentionChanged')
    }
    return showPreview(reply)
  }
  const error =
    reply.kind === 'preview' ? RETENTION_CHANGED : retentionError(reply.failure)
  const [key] = error.formErrors ?? []
  if (confirmed) {
    if (reply.kind === 'preview') showPreview(null)
    else if (key) explainInConfirmation(key)
    return update({ error })
  }
  flushSync(() => update({ error }))
  if (key) explain(key)
}

function RetentionForm({
  formId,
  artifactId,
  retainVersions,
  versionCount,
  publisherManaged,
  hidden,
  pending,
  problem,
  draft,
  onDraftChange: setDraft,
  onPendingChange,
  onCancel,
  onUnchanged,
  onSaved,
  onFocusToggle,
}: {
  formId: string
  artifactId: string
  retainVersions: number | null
  versionCount: number
  publisherManaged?: boolean
  hidden: boolean
  pending: boolean
  problem: Problem
  draft: Draft | null
  onDraftChange: (draft: Draft) => void
  onPendingChange: (pending: boolean) => void
  onCancel: () => void
  onUnchanged: () => void
  onSaved: () => void
  onFocusToggle: () => void
}) {
  const { t } = useT()
  const revalidator = useRevalidator()
  const submission = useClientSubmitLock<'save'>()
  const confirmProblem = useProblemFocus()
  const [preview, setPreview] = useState<RetentionPreview | null>(null)
  const countRef = useRef<HTMLInputElement>(null)
  const saveRef = useRef<HTMLButtonElement>(null)
  const confirmRef = useRef<HTMLButtonElement>(null)
  const stored = storedDraft(retainVersions, versionCount)
  const shown = draft ?? stored
  const { form, fields, intent } = useForm(retentionFormSchema, {
    id: formId,
    defaultValue: stored,
    shouldValidate: 'onSubmit',
    shouldRevalidate: 'onInput',
    onInput: problem.clear,
    onError({ error, intent: submitted }) {
      const [key] = error.fieldErrors.count ?? []
      if (key && submitted?.type === 'submit')
        problem.show(countRef.current, t(key))
    },
    onSubmit(event, { value, update }) {
      event.preventDefault()
      const submitter = (event.nativeEvent as SubmitEvent).submitter
      const confirmed = submitter === confirmRef.current ? preview : null
      const proposed = proposedRetention(value)
      if (!confirmed && proposed === retainVersions) return onUnchanged()
      if (!submission.acquire('save')) return
      setDraft(shown)
      problem.clear()
      confirmProblem.clear()
      update({ error: null })
      onPendingChange(true)
      void saveRetention(artifactId, proposed, confirmed).then(
        async (reply) => {
          if (reply.kind === 'saved')
            await Promise.resolve()
              .then(() => revalidator.revalidate())
              .catch(() => {})
          submission.release()
          onPendingChange(false)
          settleReply(reply, confirmed, {
            update,
            showPreview: setPreview,
            saved: onSaved,
            explain: (key) => problem.show(saveRef.current, t(key)),
            explainInConfirmation: (key) => confirmProblem.say(t(key)),
          })
        },
      )
    },
  })
  const edit = (next: Draft) => {
    if (pending) return
    problem.clear()
    flushSync(() => setDraft(next))
    intent.validate(fields.mode.name)
  }
  const formError = form.errors?.[0]
  const problemShown = formError && !preview
  const protectionId = publisherManaged ? `${formId}-protection` : undefined
  return (
    <form
      hidden={hidden}
      className={hidden ? undefined : 'flex scroll-my-3.5 flex-col gap-3'}
      {...submission.formProps(form.props)}
    >
      <input type="hidden" name={fields.mode.name} value={shown.mode} />
      <RetentionModeFieldset
        mode={shown.mode}
        protectionId={protectionId}
        pending={pending}
        onChange={(mode) => edit({ ...shown, mode })}
      />
      {shown.mode === 'limited' ? (
        <RetentionCountField
          inputRef={countRef}
          field={fields.count}
          value={shown.count}
          protectionId={protectionId}
          pending={pending}
          onChange={(count) => setDraft({ ...shown, count })}
        />
      ) : null}
      {problemShown ? (
        <FormProblem id={form.errorId}>{t(formError)}</FormProblem>
      ) : null}
      <RetentionActions
        saveRef={saveRef}
        changed={retentionChanged(shown, retainVersions)}
        pending={pending}
        saving={pending && !preview}
        problemId={problemShown ? form.errorId : undefined}
        onCancel={onCancel}
      />
      <RetentionConfirmation
        formId={formId}
        preview={preview}
        pending={pending}
        error={preview ? formError : undefined}
        announcement={confirmProblem.announcement}
        publisherManaged={publisherManaged}
        confirmRef={confirmRef}
        onDismiss={() => {
          if (pending) return
          confirmProblem.clear()
          setPreview(null)
        }}
        onCloseAutoFocus={() => {
          const save = saveRef.current
          if (save?.isConnected && save.offsetParent !== null) save.focus()
          else onFocusToggle()
        }}
      />
    </form>
  )
}

function storedDraft(
  retainVersions: number | null,
  versionCount: number,
): Draft {
  return {
    mode: retainVersions === null ? 'all' : 'limited',
    count: String(retainVersions ?? Math.max(versionCount, 1)),
  }
}

function retentionChanged(shown: Draft, retainVersions: number | null) {
  return shown.mode === 'all'
    ? retainVersions !== null
    : retainVersions === null || proposedRetention(shown) !== retainVersions
}

function RetentionActions({
  saveRef,
  changed,
  pending,
  saving,
  problemId,
  onCancel,
}: {
  saveRef: RefObject<HTMLButtonElement | null>
  changed: boolean
  pending: boolean
  saving: boolean
  problemId: string | undefined
  onCancel: () => void
}) {
  const { t } = useT()
  return (
    <div className="flex flex-wrap justify-end gap-2">
      <Button
        type="button"
        variant="ghost"
        aria-disabled={pending || undefined}
        className={cn(lockedClassName, 'max-sm:min-h-11')}
        onClick={() => {
          if (!pending) onCancel()
        }}
      >
        {t('confirm.cancel')}
      </Button>
      <SubmitButton
        data-retention-save
        ref={saveRef}
        variant={changed ? 'default' : 'outline'}
        className="max-sm:min-h-11"
        label={t('vw.retentionSave')}
        pendingLabel={t('vw.retentionSaving')}
        pending={saving}
        aria-describedby={problemId}
      />
    </div>
  )
}

function radioRowClassName(pending: boolean) {
  return cn(
    'flex items-center gap-2 text-sm',
    pending && 'pointer-events-none opacity-50',
  )
}

function RetentionModeFieldset({
  mode,
  protectionId,
  pending,
  onChange,
}: {
  mode: RetentionMode
  protectionId: string | undefined
  pending: boolean
  onChange: (mode: RetentionMode) => void
}) {
  const { t } = useT()
  return (
    <FieldSet className="gap-2 has-[>[data-slot=radio-group]]:gap-2">
      <FieldLegend variant="label" className="mb-0">
        {t('vw.retentionTitle')}
      </FieldLegend>
      {protectionId ? (
        <FieldDescription id={protectionId}>
          {t('vw.retentionManagedProtection')}
        </FieldDescription>
      ) : null}
      <RadioGroup
        aria-describedby={protectionId}
        value={mode}
        onValueChange={(next) => onChange(next as RetentionMode)}
      >
        <label className={radioRowClassName(pending)}>
          <RadioGroupItem
            value="all"
            data-retention-all
            aria-disabled={pending || undefined}
          />
          {t('vw.retentionAll')}
        </label>
        <label className={radioRowClassName(pending)}>
          <RadioGroupItem
            value="limited"
            data-retention-limited
            aria-disabled={pending || undefined}
          />
          {t(
            protectionId ? 'vw.retentionManagedLimited' : 'vw.retentionLimited',
          )}
        </label>
      </RadioGroup>
    </FieldSet>
  )
}

function RetentionCountField({
  inputRef,
  field,
  value,
  protectionId,
  pending,
  onChange,
}: {
  inputRef: RefObject<HTMLInputElement | null>
  field: { id: string; name: string; errorId: string; errors?: TKey[] }
  value: string
  protectionId: string | undefined
  pending: boolean
  onChange: (count: string) => void
}) {
  const { t } = useT()
  const error = field.errors?.[0]
  return (
    <Field data-invalid={error ? true : undefined}>
      <FieldLabel htmlFor={field.id}>
        {t(protectionId ? 'vw.retentionManagedCount' : 'vw.retentionCount')}
      </FieldLabel>
      <Input
        ref={inputRef}
        id={field.id}
        name={field.name}
        type="number"
        inputMode="numeric"
        min="1"
        step="1"
        readOnly={pending}
        value={value}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy(protectionId, error && field.errorId)}
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      {error ? (
        <FieldError id={field.errorId} announce={false}>
          {t(error)}
        </FieldError>
      ) : null}
    </Field>
  )
}

function RetentionConfirmation({
  formId,
  preview,
  pending,
  error,
  announcement,
  publisherManaged,
  confirmRef,
  onDismiss,
  onCloseAutoFocus,
}: {
  formId: string
  preview: RetentionPreview | null
  pending: boolean
  error: TKey | undefined
  announcement: string | null
  publisherManaged?: boolean
  confirmRef: RefObject<HTMLButtonElement | null>
  onDismiss: () => void
  onCloseAutoFocus: () => void
}) {
  const { t } = useT()
  const errorId = `${formId}-confirm-problem`
  const one = preview?.count === 1
  return (
    <AlertDialog
      open={preview !== null}
      onOpenChange={(open) => {
        if (!open) onDismiss()
      }}
    >
      <AlertDialogContent
        onMouseDown={(event) => {
          if (pending) event.preventDefault()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          onCloseAutoFocus()
        }}
      >
        <AlertDialogHeader>
          <AlertDialogTitle>
            {t(
              publisherManaged
                ? 'vw.retentionManagedConfirmTitle'
                : 'vw.retentionConfirmTitle',
            )}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {t(
              publisherManaged
                ? one
                  ? 'vw.retentionManagedConfirmOne'
                  : 'vw.retentionManagedConfirm'
                : one
                  ? 'vw.retentionConfirmOne'
                  : 'vw.retentionConfirm',
              { count: preview?.count ?? 0 },
            )}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error ? <FormProblem id={errorId}>{t(error)}</FormProblem> : null}
        <p role="status" className="sr-only" data-retention-confirm-status>
          {announcement}
        </p>
        <AlertDialogFooter>
          <AlertDialogCancel
            aria-disabled={pending || undefined}
            className={cn(lockedClassName, 'max-sm:min-h-11')}
            onClick={(event) => {
              if (pending) event.preventDefault()
            }}
          >
            {t('confirm.cancel')}
          </AlertDialogCancel>
          <SubmitButton
            ref={confirmRef}
            form={formId}
            variant="destructive"
            className="max-sm:min-h-11"
            label={t('vw.retentionConfirmSave')}
            pendingLabel={t('vw.retentionRemoving')}
            pending={pending}
            aria-describedby={error ? errorId : undefined}
          />
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
