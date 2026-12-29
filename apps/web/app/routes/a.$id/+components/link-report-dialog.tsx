import { BaseControl, useControl, useFormData } from '@conform-to/react/future'
import { type RefObject, useRef, useState } from 'react'
// react-doctor-disable-next-line react-doctor/no-flush-sync -- a refused report renders its reason before focus moves to Submit, so Submit is read with it
import { flushSync } from 'react-dom'
import { CharacterCounter } from '~/components/form/character-counter'
import { FormProblem } from '~/components/form/form-problem'
import { SubmitButton } from '~/components/form/submit-button'
import { Button } from '@artifactshare/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@artifactshare/ui/dialog'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@artifactshare/ui/field'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@artifactshare/ui/select'
import { Textarea } from '@artifactshare/ui/textarea'
import { useAdjustOnChange } from '~/hooks/use-adjust-on-change'
import { useProblemFocus } from '~/hooks/use-problem-focus'
import { useClientSubmitLock } from '~/hooks/use-submit-lock'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { describedBy } from '~/lib/described-by'
import { useForm } from '~/lib/forms'
import {
  LINK_REPORT_NOTE_MAX,
  LINK_REPORT_REASONS,
  linkReportError,
  linkReportFormSchema,
  linkReportNoteLength,
  sendLinkReport,
} from '~/lib/link-report'
import { lockedClassName } from '@artifactshare/ui/locked-class-name'

type SubmitLock = ReturnType<typeof useClientSubmitLock<'send'>>

const footerButtonClassName = 'max-sm:min-h-11'

function focusOnMount(node: HTMLElement | null) {
  node?.focus()
}

export function LinkReportDialog({
  shareableId,
  open,
  onOpenChange,
  returnFocusTo,
}: {
  shareableId: string
  open: boolean
  onOpenChange: (open: boolean) => void
  returnFocusTo?: RefObject<HTMLElement | null>
}) {
  const { t } = useT()
  const submission = useClientSubmitLock<'send'>()
  const pending = submission.pending !== null
  const [sent, setSent] = useState(false)
  useAdjustOnChange(open, (isOpen) => {
    if (isOpen) setSent(false)
  })
  const close = () => {
    if (!pending) onOpenChange(false)
  }
  return (
    <Dialog open={open} onOpenChange={(next) => (next ? undefined : close())}>
      <DialogContent
        closeLabel={t('common.close')}
        showCloseButton={!sent}
        closeDisabled={pending}
        onCloseAutoFocus={(event) => {
          const target = returnFocusTo?.current
          if (!target || !target.isConnected || target.offsetParent === null)
            return
          event.preventDefault()
          target.focus({ preventScroll: true })
        }}
      >
        {sent ? (
          <>
            <DialogHeader>
              <DialogTitle>{t('vw.linkSafety.thanksTitle')}</DialogTitle>
              <DialogDescription>
                {t('vw.linkSafety.thanksBody')}
              </DialogDescription>
            </DialogHeader>
            <DialogFooter>
              <Button
                ref={focusOnMount}
                className={footerButtonClassName}
                onClick={close}
              >
                {t('vw.linkSafety.close')}
              </Button>
            </DialogFooter>
          </>
        ) : (
          <>
            <DialogHeader>
              <DialogTitle>{t('vw.linkSafety.reportTitle')}</DialogTitle>
              <DialogDescription>
                {t('vw.linkSafety.reportDescription')}
              </DialogDescription>
            </DialogHeader>
            <ReportForm
              shareableId={shareableId}
              submission={submission}
              onCancel={close}
              onSent={() => setSent(true)}
            />
          </>
        )}
      </DialogContent>
    </Dialog>
  )
}

function ReportForm({
  shareableId,
  submission,
  onCancel,
  onSent,
}: {
  shareableId: string
  submission: SubmitLock
  onCancel: () => void
  onSent: () => void
}) {
  const { t } = useT()
  const pending = submission.pending !== null
  const problem = useProblemFocus()
  const reasonRef = useRef<HTMLButtonElement>(null)
  const noteRef = useRef<HTMLTextAreaElement>(null)
  const submitRef = useRef<HTMLButtonElement>(null)
  const formId = `link-report-${shareableId}`
  const say = (key: TKey) => t(key, { max: LINK_REPORT_NOTE_MAX })
  const { form, fields } = useForm(linkReportFormSchema, {
    id: formId,
    shouldValidate: 'onSubmit',
    shouldRevalidate: 'onInput',
    onInput: problem.clear,
    onError({ error, intent }) {
      if (intent?.type !== 'submit') return
      const [reasonError] = error.fieldErrors.reason ?? []
      const [noteError] = error.fieldErrors.note ?? []
      if (reasonError) problem.show(reasonRef.current, say(reasonError))
      else if (noteError) problem.show(noteRef.current, say(noteError))
    },
    onSubmit(event, { value, update }) {
      event.preventDefault()
      if (!submission.acquire('send')) return
      problem.clear()
      update({ error: null })
      void sendLinkReport(shareableId, value).then((failure) => {
        submission.release()
        if (!failure) return onSent()
        const error = linkReportError(failure)
        flushSync(() => update({ error }))
        const [key] = error.formErrors ?? []
        if (key) problem.show(submitRef.current, say(key))
      })
    },
  })
  const control = useControl<string>({
    defaultValue: '',
    onFocus: () => reasonRef.current?.focus(),
  })
  const [reasonOpen, setReasonOpen] = useState(false)
  const noteLength = useFormData(
    formId,
    (data) => linkReportNoteLength(data.get(fields.note.name) ?? ''),
    { fallback: 0 },
  )
  const reason = fields.reason
  const note = fields.note
  const reasonError = reason.errors?.[0]
  const noteError = note.errors?.[0]
  const formError = form.errors?.[0]
  const countId = `${note.id}-count`
  return (
    <form className="grid gap-4" {...submission.formProps(form.props)}>
      <Field data-invalid={reasonError ? true : undefined}>
        <FieldLabel htmlFor={reason.id}>{t('vw.linkSafety.reason')}</FieldLabel>
        <BaseControl
          name={reason.name}
          defaultValue=""
          ref={control.register}
        />
        <Select
          open={reasonOpen}
          onOpenChange={(next) => setReasonOpen(next && !pending)}
          value={control.value ?? ''}
          onValueChange={pending ? undefined : control.change}
        >
          <SelectTrigger
            ref={reasonRef}
            id={reason.id}
            className="w-full aria-disabled:cursor-not-allowed aria-disabled:opacity-50 aria-disabled:[--input:var(--border)]"
            aria-invalid={reasonError ? true : undefined}
            aria-disabled={pending || undefined}
            aria-describedby={reasonError ? reason.errorId : undefined}
          >
            <SelectValue placeholder={t('vw.linkSafety.reasonPlaceholder')} />
          </SelectTrigger>
          <SelectContent>
            {LINK_REPORT_REASONS.map((value) => (
              <SelectItem key={value} value={value}>
                {t(`vw.linkSafety.reason.${value}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {reasonError ? (
          <FieldError id={reason.errorId} announce={false}>
            {say(reasonError)}
          </FieldError>
        ) : null}
      </Field>
      <Field data-invalid={noteError ? true : undefined}>
        <FieldLabel htmlFor={note.id}>{t('vw.linkSafety.note')}</FieldLabel>
        <Textarea
          ref={noteRef}
          id={note.id}
          name={note.name}
          className="max-h-48"
          readOnly={pending}
          placeholder={t('vw.linkSafety.notePlaceholder')}
          aria-invalid={noteError ? true : undefined}
          aria-describedby={describedBy(
            note.descriptionId,
            countId,
            noteError && note.errorId,
          )}
        />
        <div className="flex items-start justify-between gap-3">
          <FieldDescription id={note.descriptionId}>
            {t('vw.linkSafety.noteGuidance')}
          </FieldDescription>
          <CharacterCounter
            id={countId}
            length={noteLength}
            max={LINK_REPORT_NOTE_MAX}
            className="shrink-0 pt-px"
          />
        </div>
        {noteError ? (
          <FieldError id={note.errorId} announce={false}>
            {say(noteError)}
          </FieldError>
        ) : null}
      </Field>
      {formError ? (
        <FormProblem id={form.errorId}>{say(formError)}</FormProblem>
      ) : null}
      <p role="status" className="sr-only">
        {problem.announcement}
      </p>
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          aria-disabled={pending || undefined}
          className={`${lockedClassName} ${footerButtonClassName}`}
          onClick={onCancel}
        >
          {t('confirm.cancel')}
        </Button>
        <SubmitButton
          ref={submitRef}
          label={t('vw.linkSafety.submit')}
          pendingLabel={t('vw.linkSafety.submitting')}
          pending={pending}
          aria-describedby={formError ? form.errorId : undefined}
          className={footerButtonClassName}
        />
      </DialogFooter>
    </form>
  )
}
