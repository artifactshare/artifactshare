import { useFormData } from '@conform-to/react/future'
import { useCallback, useRef, useState } from 'react'
// react-doctor-disable-next-line react-doctor/no-flush-sync -- a refused request renders its reason before focus returns to the message, so the message is read with it
import { flushSync } from 'react-dom'
import { useRelativeTime } from '~/components/app/render-clock'
import { CharacterCounter } from '~/components/form/character-counter'
import { SubmitButton } from '~/components/form/submit-button'
import { Button } from '~/components/ui/button'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '~/components/ui/field'
import { Textarea } from '~/components/ui/textarea'
import { useProblemFocus } from '~/hooks/use-problem-focus'
import { useClientSubmitLock } from '~/hooks/use-submit-lock'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { useForm } from '~/lib/forms'
import {
  LINK_APPEAL_MESSAGE_MAX,
  linkAppealFormSchema,
  linkAppealLength,
  linkAppealOutcome,
  type LinkAppealState,
  sendLinkAppeal,
} from '~/lib/link-appeal'
import { submitOnModEnter } from './comment-thread-parts'

function focusOnMount(node: HTMLElement | null) {
  node?.focus()
}

export function SuspendedLinkBanner({
  shareableId,
  reason,
  appeal,
}: {
  shareableId: string
  reason: string | null
  appeal: LinkAppealState | null
}) {
  const { t, locale } = useT()
  const relativeTime = useRelativeTime()
  const [sentNow, setSentNow] = useState(false)
  const [askingAgain, setAskingAgain] = useState(false)
  const showForm = !sentNow && (appeal === null || askingAgain)
  return (
    <div className="border-warning/40 bg-warning-soft relative z-[var(--z-topbar-raised)] space-y-2 border-b px-4 py-2 text-sm">
      <p>
        {t('visibilityDialog.link.suspended')}
        {reason ? (
          <span className="block">
            {t('visibilityDialog.link.suspendedReason', { reason })}
          </span>
        ) : null}
      </p>
      {showForm ? (
        <AppealForm
          shareableId={shareableId}
          focusFirst={askingAgain}
          onSent={() => setSentNow(true)}
        />
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <p
            ref={sentNow ? focusOnMount : undefined}
            tabIndex={-1}
            className="outline-none"
          >
            {sentNow || !appeal?.sentAt
              ? t('visibilityDialog.link.appealSent')
              : t('visibilityDialog.link.appealSentWhen', {
                  when: relativeTime(appeal.sentAt, locale),
                })}
          </p>
          {!sentNow && appeal && appeal.againAt === null ? (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0 max-sm:min-h-11"
              onClick={() => setAskingAgain(true)}
            >
              {t('visibilityDialog.link.appealAgain')}
            </Button>
          ) : null}
        </div>
      )}
    </div>
  )
}

function AppealForm({
  shareableId,
  focusFirst,
  onSent,
}: {
  shareableId: string
  focusFirst: boolean
  onSent: () => void
}) {
  const { t } = useT()
  const submission = useClientSubmitLock<'send'>()
  const pending = submission.pending !== null
  const problem = useProblemFocus()
  const messageRef = useRef<HTMLTextAreaElement | null>(null)
  const attachMessage = useCallback(
    (node: HTMLTextAreaElement | null) => {
      messageRef.current = node
      if (focusFirst) node?.focus()
    },
    [focusFirst],
  )
  const formId = `link-appeal-${shareableId}`
  const say = (key: TKey) => t(key, { max: LINK_APPEAL_MESSAGE_MAX })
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
      void sendLinkAppeal(shareableId, value.message).then((failure) => {
        submission.release()
        const outcome = linkAppealOutcome(failure)
        if (outcome === 'sent') return onSent()
        flushSync(() => update({ error: outcome }))
        const [key] = outcome.fieldErrors?.message ?? outcome.formErrors ?? []
        if (key) problem.show(messageRef.current, say(key))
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
  const error = fieldError ?? form.errors?.[0]
  const countId = `${field.id}-count`
  return (
    <form {...submission.formProps(form.props)}>
      <Field data-invalid={fieldError ? true : undefined} className="gap-1.5">
        <FieldLabel htmlFor={field.id}>
          {t('visibilityDialog.link.appeal')}
        </FieldLabel>
        <div className="flex items-start gap-2 max-sm:flex-col max-sm:items-stretch">
          <div className="grid min-w-0 flex-1 gap-1">
            <Textarea
              ref={attachMessage}
              id={field.id}
              name={field.name}
              rows={2}
              readOnly={pending}
              className="bg-background max-h-40"
              aria-invalid={fieldError ? true : undefined}
              aria-describedby={[
                field.descriptionId,
                countId,
                error && field.errorId,
              ]
                .filter(Boolean)
                .join(' ')}
              onKeyDown={submitOnModEnter}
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
            {error ? (
              <FieldError id={field.errorId} announce={false}>
                {say(error)}
              </FieldError>
            ) : null}
          </div>
          <SubmitButton
            label={t('visibilityDialog.link.appealSend')}
            pendingLabel={t('visibilityDialog.link.appealSending')}
            pending={pending}
            variant="outline"
            size="sm"
            aria-keyshortcuts="Meta+Enter Control+Enter"
            className="bg-background max-sm:min-h-11"
          />
        </div>
      </Field>
      <p role="status" className="sr-only">
        {problem.announcement}
      </p>
    </form>
  )
}
