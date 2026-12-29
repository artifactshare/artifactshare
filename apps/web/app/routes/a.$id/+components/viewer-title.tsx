import { useFormData } from '@conform-to/react/future'
import { XIcon } from '@phosphor-icons/react'
import { useCallback, useRef } from 'react'
import { flushSync } from 'react-dom'
import { CharacterCounter } from '~/components/form/character-counter'
import { FormProblem } from '~/components/form/form-problem'
import { Button } from '@artifactshare/ui/button'
import { FieldError } from '@artifactshare/ui/field'
import { Input } from '@artifactshare/ui/input'
import { useProblemFocus } from '~/hooks/use-problem-focus'
import { useClientSubmitLock } from '~/hooks/use-submit-lock'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { describedBy } from '~/lib/described-by'
import { editableTitle } from '~/lib/display-title'
import { useForm } from '~/lib/forms'
import { MAX_TITLE_OVERRIDE_LENGTH } from '~/lib/product-contracts'
import {
  type StoredTitle,
  titleCountVisible,
  titleLength,
  titleOverrideError,
  titleOverrideFormSchema,
  titleOverrideUnchanged,
} from '~/lib/title-override'
import { cn } from '@artifactshare/ui/utils'
import type { useEditTitle } from '../+hooks/use-edit-title'
import { lockedClassName } from '@artifactshare/ui/locked-class-name'

const headingClassName =
  'm-0 min-w-0 flex-1 [font:inherit] max-phone:overflow-hidden'
const nameClassName =
  'line-clamp-2 overflow-hidden text-sm leading-(--lh-snug) font-medium break-all max-phone:block max-phone:w-full max-phone:max-w-full max-phone:truncate max-phone:break-normal'
const editableNameClassName =
  'h-auto min-h-0 justify-start rounded-[var(--r-sm)] p-0 px-1 py-px -m-px text-left text-sm leading-(--lh-snug) font-medium whitespace-normal text-inherit hover:bg-accent focus-visible:border-transparent [&_svg]:hidden'
const titleFormClassName =
  'relative mt-0.5 flex w-[var(--width-viewer-title-input)] min-w-title-input-min items-center gap-1 max-phone:w-full max-phone:min-w-0 max-phone:flex-1'
const titleInputClassName =
  'bg-background h-7 min-w-0 flex-1 rounded-[var(--r-sm)] px-2 max-phone:h-8'
const titleNoteClassName =
  'bg-background pointer-events-none absolute inset-x-0 top-full z-10 flex items-start justify-between gap-2 pt-0.5 text-xs'

const HEADING_ID = 'viewer-heading'
const EDIT_HINT_ID = 'viewer-title-edit-hint'
const FORM_ID = 'viewer-title-form'

type EditTitle = ReturnType<typeof useEditTitle>

export function ViewerTitle({
  canEditTitle,
  editTitle,
  stored,
  title,
}: {
  canEditTitle: boolean
  editTitle: EditTitle
  stored: StoredTitle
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
            stored={stored}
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
  stored,
  save,
  say,
  clear,
  onDone,
}: {
  stored: StoredTitle
  save: EditTitle['save']
  say: (text: string) => void
  clear: () => void
  onDone: (form: HTMLFormElement | null) => void
}) {
  const { t } = useT()
  const submission = useClientSubmitLock<'save'>()
  const pending = submission.pending !== null
  const formRef = useRef<HTMLFormElement>(null)
  const inputRef = useRef<HTMLInputElement | null>(null)
  const failedValue = useRef<string | null>(null)
  const current = editableTitle(stored)
  const attachInput = useCallback((node: HTMLInputElement | null) => {
    inputRef.current = node
    node?.focus()
    node?.select()
  }, [])
  const message = (key: TKey) => t(key, { max: MAX_TITLE_OVERRIDE_LENGTH })
  const leave = () => onDone(formRef.current)
  const cancel = () => {
    if (pending) return
    clear()
    leave()
  }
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
    onSubmit(event, { formData, value, update }) {
      event.preventDefault()
      if (titleOverrideUnchanged(value.title, stored)) return leave()
      if (!submission.acquire('save')) return
      clear()
      update({ error: null })
      const typed = formData.get(fields.title.name)
      void save(value.title).then((failure) => {
        submission.release()
        if (!failure) {
          say(t('titleForm.saved'))
          return leave()
        }
        const error = titleOverrideError(failure)
        failedValue.current = typeof typed === 'string' ? typed : ''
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
  const formError = form.errors?.[0]
  const showCount = titleCountVisible(length)
  const countId = `${field.id}-count`
  const hintId = `${field.id}-hint`
  const formProps = submission.formProps(form.props)
  return (
    <form
      ref={formRef}
      className={titleFormClassName}
      {...formProps}
      onBlur={(event) => {
        formProps.onBlur(event)
        if (event.currentTarget.contains(event.relatedTarget)) return
        if (inputRef.current?.value === failedValue.current) return
        event.currentTarget.requestSubmit()
      }}
    >
      <Input
        ref={attachInput}
        id={field.id}
        name={field.name}
        defaultValue={field.defaultValue}
        className={titleInputClassName}
        autoComplete="off"
        enterKeyHint="done"
        readOnly={pending}
        aria-label={t('vw.editTitleInputLabel')}
        aria-invalid={fieldError ? true : undefined}
        aria-describedby={describedBy(
          hintId,
          showCount && countId,
          fieldError && field.errorId,
          formError && form.errorId,
        )}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return
          event.preventDefault()
          cancel()
        }}
      />
      <Button
        type="button"
        variant="ghost"
        size="icon-sm"
        aria-label={t('confirm.cancel')}
        aria-disabled={pending || undefined}
        className={`max-phone:size-8 ${lockedClassName}`}
        onMouseDown={(event) => event.preventDefault()}
        onClick={cancel}
      >
        <XIcon />
      </Button>
      <div className={titleNoteClassName}>
        <div className="min-w-0">
          {fieldError ? (
            <FieldError
              id={field.errorId}
              announce={false}
              className="text-xs text-pretty"
            >
              {message(fieldError)}
            </FieldError>
          ) : formError ? (
            <FormProblem id={form.errorId} className="text-xs">
              {message(formError)}
            </FormProblem>
          ) : pending ? (
            <p className="text-muted-foreground">{t('titleForm.saving')}</p>
          ) : null}
          <p
            id={hintId}
            className="text-muted-foreground text-pretty"
            hidden={Boolean(fieldError || formError || pending)}
          >
            {t('titleForm.hint')}
          </p>
        </div>
        {showCount ? (
          <CharacterCounter
            id={countId}
            length={length}
            max={MAX_TITLE_OVERRIDE_LENGTH}
            className="shrink-0"
          />
        ) : null}
      </div>
    </form>
  )
}
