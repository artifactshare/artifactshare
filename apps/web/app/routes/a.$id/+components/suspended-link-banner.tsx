import { useFormData } from '@conform-to/react/future'
import { CaretDownIcon } from '@phosphor-icons/react'
import { useCallback, useRef, useState } from 'react'
// react-doctor-disable-next-line react-doctor/no-flush-sync -- a refused request renders its reason before focus moves, so the focused control is read with it
import { flushSync } from 'react-dom'
import { useRelativeTime } from '~/components/app/render-clock'
import { CharacterCounter } from '~/components/form/character-counter'
import { FormProblem } from '~/components/form/form-problem'
import { SubmitButton } from '~/components/form/submit-button'
import { Button } from '@artifactshare/ui/button'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@artifactshare/ui/field'
import { Textarea } from '@artifactshare/ui/textarea'
import { useProblemFocus } from '~/hooks/use-problem-focus'
import { useClientSubmitLock } from '~/hooks/use-submit-lock'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { describedBy } from '~/lib/described-by'
import { useForm } from '~/lib/forms'
import {
  LINK_APPEAL_COOLDOWN,
  LINK_APPEAL_MESSAGE_MAX,
  linkAppealAgainAt,
  linkAppealFormSchema,
  linkAppealLength,
  linkAppealOutcome,
  type LinkAppealState,
  sendLinkAppeal,
} from '~/lib/link-appeal'
import { cn } from '@artifactshare/ui/utils'
import { lockedClassName } from '@artifactshare/ui/locked-class-name'
import { submitOnModEnter } from '~/lib/submit-on-mod-enter'

type BannerProps = {
  shareableId: string
  reason: string | null
  appeal: LinkAppealState | null
}

function focusOnMount(node: HTMLElement | null) {
  node?.focus()
}

export function SuspendedLinkBanner(props: BannerProps) {
  return <Banner key={props.shareableId} {...props} />
}

function Banner({ shareableId, reason, appeal }: BannerProps) {
  const { t } = useT()
  const [sentNow, setSentNow] = useState(false)
  const onSent = () => setSentNow(true)
  return (
    <div
      data-slot="suspended-banner"
      className="border-warning/40 bg-warning-soft relative z-[var(--z-topbar-raised)] space-y-2 border-b px-4 py-2 text-sm"
    >
      <p>
        {t('visibilityDialog.link.suspended')}
        {reason ? (
          <span className="block">
            {t('visibilityDialog.link.suspendedReason', { reason })}
          </span>
        ) : null}
      </p>
      {sentNow ? (
        <p ref={focusOnMount} tabIndex={-1} className="outline-none">
          {t('visibilityDialog.link.appealSent')}
        </p>
      ) : appeal ? (
        <AskedBefore
          shareableId={shareableId}
          appeal={appeal}
          onSent={onSent}
        />
      ) : (
        <FirstRequest shareableId={shareableId} onSent={onSent} />
      )}
    </div>
  )
}

function useDisclosure() {
  const [open, setOpen] = useState(false)
  const toggleRef = useRef<HTMLButtonElement>(null)
  return {
    open,
    toggleRef,
    toggle: () => setOpen((current) => !current),
    close: () => {
      setOpen(false)
      toggleRef.current?.focus()
    },
  }
}

function Caret({ open }: { open: boolean }) {
  return <CaretDownIcon aria-hidden className={cn(open && 'rotate-180')} />
}

function AskedBefore({
  shareableId,
  appeal,
  onSent,
}: {
  shareableId: string
  appeal: LinkAppealState
  onSent: () => void
}) {
  const { t, locale } = useT()
  const relativeTime = useRelativeTime()
  const disclosure = useDisclosure()
  const formId = `link-appeal-${shareableId}`
  return (
    <>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <p>
          <span>
            {appeal.sentAt
              ? t('visibilityDialog.link.appealSentWhen', {
                  when: relativeTime(appeal.sentAt, locale),
                })
              : t('visibilityDialog.link.appealSent')}
          </span>
          {appeal.againAt ? (
            <>
              {' '}
              <span>
                {t('visibilityDialog.link.appealAgainWhen', {
                  when: relativeTime(appeal.againAt, locale),
                })}
              </span>
            </>
          ) : null}
        </p>
        {appeal.againAt === null ? (
          <Button
            ref={disclosure.toggleRef}
            type="button"
            variant="link"
            size="sm"
            aria-expanded={disclosure.open}
            aria-controls={disclosure.open ? formId : undefined}
            className="h-auto p-0 max-sm:min-h-11"
            onClick={disclosure.toggle}
          >
            {t('visibilityDialog.link.appealAgain')}
            <Caret open={disclosure.open} />
          </Button>
        ) : null}
      </div>
      {disclosure.open ? (
        <AppealForm
          shareableId={shareableId}
          formId={formId}
          focusFirst
          labelHiddenOnPhone={false}
          onSent={onSent}
          onCancel={disclosure.close}
        />
      ) : null}
    </>
  )
}

function FirstRequest({
  shareableId,
  onSent,
}: {
  shareableId: string
  onSent: () => void
}) {
  const { t } = useT()
  const disclosure = useDisclosure()
  const formId = `link-appeal-${shareableId}`
  return (
    <>
      <Button
        ref={disclosure.toggleRef}
        type="button"
        variant="outline"
        size="sm"
        aria-expanded={disclosure.open}
        aria-controls={formId}
        className="bg-background phone:hidden min-h-11"
        onClick={disclosure.toggle}
      >
        {t('visibilityDialog.link.appeal')}
        <Caret open={disclosure.open} />
      </Button>
      <AppealForm
        shareableId={shareableId}
        formId={formId}
        focusFirst={disclosure.open}
        labelHiddenOnPhone
        onSent={onSent}
        onCancel={disclosure.open ? disclosure.close : undefined}
        className={cn(!disclosure.open && 'max-phone:hidden')}
      />
    </>
  )
}

function AppealForm({
  shareableId,
  formId,
  focusFirst,
  labelHiddenOnPhone,
  onSent,
  onCancel,
  className,
}: {
  shareableId: string
  formId: string
  focusFirst: boolean
  labelHiddenOnPhone: boolean
  onSent: () => void
  onCancel: (() => void) | undefined
  className?: string
}) {
  const { t, locale } = useT()
  const relativeTime = useRelativeTime()
  const submission = useClientSubmitLock<'send'>()
  const pending = submission.pending !== null
  const problem = useProblemFocus()
  const [againAt, setAgainAt] = useState<string | null>(null)
  const messageRef = useRef<HTMLTextAreaElement | null>(null)
  const sendRef = useRef<HTMLButtonElement>(null)
  const attachMessage = useCallback(
    (node: HTMLTextAreaElement | null) => {
      messageRef.current = node
      if (focusFirst) node?.focus()
    },
    [focusFirst],
  )
  const say = (key: TKey, at = againAt) =>
    key === LINK_APPEAL_COOLDOWN && at
      ? `${t(key)} ${t('visibilityDialog.link.appealAgainWhen', {
          when: relativeTime(at, locale),
        })}`
      : t(key, { max: LINK_APPEAL_MESSAGE_MAX })
  const { form, fields } = useForm(linkAppealFormSchema, {
    id: formId,
    shouldValidate: 'onSubmit',
    shouldRevalidate: 'onInput',
    onInput: problem.clear,
    onError({ error, intent }) {
      const [key] = error.fieldErrors.message ?? []
      if (key && intent?.type === 'submit')
        problem.show(messageRef.current, say(key))
    },
    onSubmit(event, { value, update }) {
      event.preventDefault()
      if (!submission.acquire('send')) return
      problem.clear()
      update({ error: null })
      void sendLinkAppeal(shareableId, value.message).then((failure) => {
        submission.release()
        const outcome = linkAppealOutcome(failure)
        if (outcome === 'sent') return onSent()
        const at = linkAppealAgainAt(failure)
        flushSync(() => {
          setAgainAt(at)
          update({ error: outcome })
        })
        const [fieldError] = outcome.fieldErrors?.message ?? []
        const [formError] = outcome.formErrors ?? []
        if (fieldError) problem.show(messageRef.current, say(fieldError))
        else if (formError) problem.show(sendRef.current, say(formError, at))
      })
    },
  })
  const length = useFormData(
    formId,
    (data) => linkAppealLength(data.get(fields.message.name) ?? ''),
    { fallback: 0 },
  )
  const field = fields.message
  const fieldError = field.errors?.[0]
  const formError = form.errors?.[0]
  const countId = `${field.id}-count`
  return (
    <form
      className={cn('grid max-w-2xl gap-2', className)}
      {...submission.formProps(form.props)}
    >
      <Field data-invalid={fieldError ? true : undefined} className="gap-1.5">
        <FieldLabel
          htmlFor={field.id}
          className={cn(labelHiddenOnPhone && 'max-phone:sr-only')}
        >
          {t('visibilityDialog.link.appeal')}
        </FieldLabel>
        <Textarea
          ref={attachMessage}
          id={field.id}
          name={field.name}
          rows={2}
          required
          readOnly={pending}
          className="bg-background max-h-40"
          aria-invalid={fieldError ? true : undefined}
          aria-describedby={describedBy(
            field.descriptionId,
            countId,
            fieldError && field.errorId,
          )}
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return submitOnModEnter(event)
            if (!onCancel || pending) return
            event.preventDefault()
            onCancel()
          }}
        />
        <div className="flex items-start justify-between gap-3">
          <FieldDescription id={field.descriptionId}>
            {t('visibilityDialog.link.appealHint')}
          </FieldDescription>
          <CharacterCounter
            id={countId}
            length={length}
            max={LINK_APPEAL_MESSAGE_MAX}
            className="shrink-0 pt-px"
          />
        </div>
        {fieldError ? (
          <FieldError id={field.errorId} announce={false}>
            {say(fieldError)}
          </FieldError>
        ) : null}
      </Field>
      {formError ? (
        <FormProblem id={form.errorId}>{say(formError)}</FormProblem>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <SubmitButton
          ref={sendRef}
          label={t('visibilityDialog.link.appealSend')}
          pendingLabel={t('visibilityDialog.link.appealSending')}
          pending={pending}
          variant="outline"
          size="sm"
          aria-keyshortcuts="Meta+Enter Control+Enter"
          aria-describedby={formError ? form.errorId : undefined}
          className="bg-background max-sm:min-h-11"
        />
        {onCancel ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            aria-disabled={pending || undefined}
            className={`${lockedClassName} max-sm:min-h-11`}
            onClick={onCancel}
          >
            {t('confirm.cancel')}
          </Button>
        ) : null}
      </div>
      <p role="status" className="sr-only">
        {problem.announcement}
      </p>
    </form>
  )
}
