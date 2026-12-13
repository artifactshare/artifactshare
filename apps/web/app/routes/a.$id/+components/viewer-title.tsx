import { useFormData } from '@conform-to/react/future'
import { useCallback, useRef } from 'react'
import { flushSync } from 'react-dom'
import { CharacterCounter } from '~/components/form/character-counter'
import { Button } from '~/components/ui/button'
import { FieldError } from '~/components/ui/field'
import { Input } from '~/components/ui/input'
import { useProblemFocus } from '~/hooks/use-problem-focus'
import { useClientSubmitLock } from '~/hooks/use-submit-lock'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { useForm } from '~/lib/forms'
import { MAX_TITLE_OVERRIDE_LENGTH } from '~/lib/product-contracts'
import {
  titleCountVisible,
  titleLength,
  titleOverrideError,
  titleOverrideFormSchema,
  titleOverrideUnchanged,
} from '~/lib/title-override'
import { cn } from '~/lib/utils'
import type { useEditTitle } from '../+hooks/use-edit-title'

const headingClassName =
  'm-0 min-w-0 flex-1 [font:inherit] max-phone:overflow-hidden'
const nameClassName =
  'line-clamp-2 overflow-hidden text-sm leading-(--lh-snug) font-medium break-all max-phone:block max-phone:w-full max-phone:max-w-full max-phone:truncate max-phone:break-normal'
const editableNameClassName =
  'h-auto min-h-0 justify-start rounded-[var(--r-sm)] p-0 px-1 py-px -m-px text-left text-sm leading-(--lh-snug) font-medium whitespace-normal text-inherit hover:bg-accent focus-visible:border-transparent [&_svg]:hidden'
const titleFormClassName =
  'flex w-[var(--width-viewer-title-input)] min-w-title-input-min flex-col gap-0.5 max-phone:w-full max-phone:min-w-0 max-phone:flex-1'
const titleInputClassName =
  'bg-background h-7 rounded-[var(--r-sm)] px-2 max-phone:h-8'

const HEADING_ID = 'viewer-heading'
const EDIT_HINT_ID = 'viewer-title-edit-hint'
const FORM_ID = 'viewer-title-form'

type EditTitle = ReturnType<typeof useEditTitle>

export function ViewerTitle({
  canEditTitle,
  editTitle,
  current,
  title,
}: {
  canEditTitle: boolean
  editTitle: EditTitle
  current: string | null
  title: string
}) {
  const { t } = useT()
  const buttonRef = useRef<HTMLButtonElement>(null)
  const problem = useProblemFocus()
  if (!canEditTitle) {
    return (
      <h1 id={HEADING_ID} className={headingClassName}>
        <span className={nameClassName} title={title}>
          {title}
        </span>
      </h1>
    )
  }
  const finish = (form: HTMLFormElement | null) => {
    const focusStayedInField = form?.contains(document.activeElement) ?? false
    flushSync(editTitle.stop)
    if (focusStayedInField) buttonRef.current?.focus()
  }
  return (
    <>
      {editTitle.isEditing ? (
        <>
          <h1 id={HEADING_ID} className="sr-only">
            {title}
          </h1>
          <TitleForm
            current={current}
            save={editTitle.save}
            say={problem.say}
            clear={problem.clear}
            onDone={finish}
          />
        </>
      ) : (
        <h1 id={HEADING_ID} className={headingClassName}>
          <Button
            ref={buttonRef}
            type="button"
            variant="ghost"
            className={cn(nameClassName, editableNameClassName)}
            title={title}
            aria-describedby={EDIT_HINT_ID}
            onClick={() => {
              problem.clear()
              editTitle.start()
            }}
          >
            {title}
          </Button>
        </h1>
      )}
      <span id={EDIT_HINT_ID} hidden>
        {t('titleForm.editHint')}
      </span>
      <p role="status" className="sr-only">
        {problem.announcement}
      </p>
    </>
  )
}

function TitleForm({
  current,
  save,
  say,
  clear,
  onDone,
}: {
  current: string | null
  save: EditTitle['save']
  say: (text: string) => void
  clear: () => void
  onDone: (form: HTMLFormElement | null) => void
}) {
  const { t } = useT()
  const submission = useClientSubmitLock<'save'>()
  const pending = submission.pending !== null
  const formRef = useRef<HTMLFormElement>(null)
  const focusOnMount = useCallback((node: HTMLInputElement | null) => {
    node?.focus()
    node?.select()
  }, [])
  const message = (key: TKey) => t(key, { max: MAX_TITLE_OVERRIDE_LENGTH })
  const leave = () => onDone(formRef.current)
  const { form, fields } = useForm(titleOverrideFormSchema, {
    id: FORM_ID,
    defaultValue: { title: current ?? '' },
    shouldValidate: 'onSubmit',
    shouldRevalidate: 'onInput',
    onInput: clear,
    onError({ error, intent }) {
      const [key] = error.fieldErrors.title ?? []
      if (key && intent?.type === 'submit') say(message(key))
    },
    onSubmit(event, { value, update }) {
      event.preventDefault()
      if (titleOverrideUnchanged(value.title, current)) return leave()
      if (!submission.acquire('save')) return
      clear()
      void save(value.title).then((failure) => {
        submission.release()
        if (!failure) {
          say(t('titleForm.saved'))
          return leave()
        }
        const error = titleOverrideError(failure)
        flushSync(() => update({ error }))
        const [key] = error.fieldErrors?.title ?? error.formErrors ?? []
        if (key) say(message(key))
      })
    },
  })
  const length = useFormData(
    FORM_ID,
    (data) => titleLength(data.get(fields.title.name) ?? ''),
    { fallback: titleLength(current ?? '') },
  )
  const field = fields.title
  const fieldError = field.errors?.[0]
  const error = fieldError ?? form.errors?.[0]
  const showCount = titleCountVisible(length)
  const countId = `${field.id}-count`
  const hintId = `${field.id}-hint`
  return (
    <form
      ref={formRef}
      className={titleFormClassName}
      {...submission.formProps(form.props)}
    >
      <Input
        ref={focusOnMount}
        id={field.id}
        name={field.name}
        defaultValue={field.defaultValue}
        className={titleInputClassName}
        autoComplete="off"
        enterKeyHint="done"
        readOnly={pending}
        aria-label={t('vw.editTitleInputLabel')}
        placeholder={t('titleForm.hint')}
        aria-invalid={fieldError ? true : undefined}
        aria-describedby={describedBy(
          hintId,
          showCount && countId,
          error && field.errorId,
        )}
        onBlur={(event) => event.currentTarget.form?.requestSubmit()}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          if (pending) return
          clear()
          leave()
        }}
      />
      <span id={hintId} hidden>
        {t('titleForm.hint')}
      </span>
      {error || showCount ? (
        <div className="flex items-start justify-between gap-2">
          {error ? (
            <FieldError
              id={field.errorId}
              announce={false}
              className="text-xs text-pretty"
            >
              {message(error)}
            </FieldError>
          ) : null}
          {showCount ? (
            <CharacterCounter
              id={countId}
              length={length}
              max={MAX_TITLE_OVERRIDE_LENGTH}
              className="ml-auto shrink-0"
            />
          ) : null}
        </div>
      ) : null}
    </form>
  )
}

function describedBy(...ids: Array<string | false | undefined>) {
  return ids.filter(Boolean).join(' ') || undefined
}
