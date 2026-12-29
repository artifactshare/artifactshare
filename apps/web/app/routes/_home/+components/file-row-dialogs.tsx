import { useFormData } from '@conform-to/react/future'
import { useEffect, useRef, useState } from 'react'
// react-doctor-disable-next-line react-doctor/no-flush-sync -- a failed save renders its error before focus returns to the title field, so the field is read with it
import { flushSync } from 'react-dom'
import { useFetcher, useRevalidator } from 'react-router'
import { toast } from 'sonner'
import { CharacterCounter } from '~/components/form/character-counter'
import { FormProblem } from '~/components/form/form-problem'
import { SubmitButton } from '~/components/form/submit-button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@artifactshare/ui/dialog'
import { Button } from '@artifactshare/ui/button'
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from '@artifactshare/ui/field'
import { Input } from '@artifactshare/ui/input'
import { useProblemFocus } from '~/hooks/use-problem-focus'
import { useClientSubmitLock } from '~/hooks/use-submit-lock'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { describedBy } from '~/lib/described-by'
import { displayTitle, editableTitle } from '~/lib/display-title'
import { useForm } from '~/lib/forms'
import { MAX_TITLE_OVERRIDE_LENGTH } from '~/lib/product-contracts'
import type {
  EditableVisibility,
  ProjectBaseVisibility,
  Visibility,
} from '~/lib/shareable-types'
import type { GrantEntry } from '~/modules/sharing'
import { MoveShareableDialog } from '../../a.$id/+components/move-shareable-dialog'
import { RemoveConfirmDialog } from '../../a.$id/+components/remove-confirm-dialog'
import { VisibilityDialog } from '../../a.$id/+components/visibility-dialog'
import type { FileRowData } from '~/lib/file-row-data'
import {
  saveTitleOverride,
  titleCountVisible,
  titleLength,
  titleOverrideError,
  titleOverrideFormSchema,
  titleOverrideUnchanged,
} from '~/lib/title-override'
import { lockedClassName } from '@artifactshare/ui/locked-class-name'

export type FileRowAction = 'rename' | 'move' | 'visibility' | 'remove'

export interface ActiveFileAction {
  action: FileRowAction
  file: FileRowData
  opener: HTMLElement | null
}

function openerOf(focused: Element | null): HTMLElement | null {
  const menuTrigger = focused
    ?.closest('[role="menu"]')
    ?.getAttribute('aria-labelledby')
  const opener = menuTrigger ? document.getElementById(menuTrigger) : focused
  return opener instanceof HTMLElement ? opener : null
}

export function useFileRowActions() {
  const [active, setActive] = useState<ActiveFileAction | null>(null)
  return {
    active,
    open: (action: FileRowAction, file: FileRowData) =>
      setActive({ action, file, opener: openerOf(document.activeElement) }),
    close: (target?: ActiveFileAction) =>
      setActive((current) =>
        target === undefined || current === target ? null : current,
      ),
  }
}

interface SharingContext {
  visibility: Visibility
  availableVisibilities: EditableVisibility[]
  grants: GrantEntry[]
  workspaceHd: string | null
  projectBaseVisibility: ProjectBaseVisibility | null
  linkSharingAvailable: boolean
  linkExpiresAt: string | null
  linkExpiryDefaultDays: number | null
  linkExpiryMaxDays: number | null
  linkExpired: boolean
  linkSuspended?: boolean
  firstShareSlackChannel?: string | null
}

export function FileRowDialogs({
  active,
  onClose,
}: {
  active: ActiveFileAction | null
  onClose: (target: ActiveFileAction) => void
}) {
  const [retainedVisibility, setRetainedVisibility] =
    useState<ActiveFileAction | null>(null)
  const displayed = active ?? retainedVisibility
  if (!displayed) return null
  const { action, file } = displayed
  const handleOpenChange = (open: boolean) => {
    if (!open) {
      setRetainedVisibility((current) =>
        current &&
        (current.action !== displayed.action ||
          current.file.id !== displayed.file.id)
          ? null
          : current,
      )
      onClose(displayed)
    }
  }
  if (action === 'rename') {
    return (
      <RenameDialog
        key={file.id}
        file={file}
        opener={displayed.opener}
        onClose={() => onClose(displayed)}
      />
    )
  }
  if (action === 'move') {
    return <ListMoveDialog file={file} onOpenChange={handleOpenChange} />
  }
  if (action === 'visibility') {
    return (
      <ListVisibilityDialog
        key={file.id}
        file={file}
        open={active === displayed}
        onOpenChange={handleOpenChange}
        onSavingChange={(saving) =>
          setRetainedVisibility((current) => {
            if (saving) return displayed
            return current === displayed ? null : current
          })
        }
      />
    )
  }
  return <ListRemoveDialog file={file} onOpenChange={handleOpenChange} />
}

export function RenameDialog({
  file,
  labels = { input: 'vw.editTitleInputLabel', hint: 'titleForm.hint' },
  opener,
  onClose,
}: {
  file: Pick<FileRowData, 'id' | 'fileName' | 'derivedTitle' | 'titleOverride'>
  labels?: { input: TKey; hint: TKey }
  opener: HTMLElement | null
  onClose: () => void
}) {
  const { t } = useT()
  const revalidator = useRevalidator()
  const submission = useClientSubmitLock<'save'>()
  const pending = submission.pending !== null
  const problem = useProblemFocus()
  const inputRef = useRef<HTMLInputElement>(null)
  const saveRef = useRef<HTMLButtonElement>(null)
  const current = editableTitle(file)
  const formId = `rename-${file.id}`
  const say = (message: TKey) => t(message, { max: MAX_TITLE_OVERRIDE_LENGTH })
  const { form, fields } = useForm(titleOverrideFormSchema, {
    id: formId,
    defaultValue: { title: current ?? '' },
    shouldValidate: 'onSubmit',
    shouldRevalidate: 'onInput',
    onInput: problem.clear,
    onError({ error, intent }) {
      const [message] = error.fieldErrors.title ?? []
      if (message && intent?.type === 'submit')
        problem.show(inputRef.current, say(message))
    },
    onSubmit(event, { value, update }) {
      event.preventDefault()
      if (titleOverrideUnchanged(value.title, file)) return onClose()
      if (!submission.acquire('save')) return
      problem.clear()
      update({ error: null })
      void saveTitleOverride(file.id, value.title).then((failure) => {
        submission.release()
        if (!failure) {
          void revalidator.revalidate()
          toast(t('titleForm.saved'))
          return onClose()
        }
        const error = titleOverrideError(failure)
        flushSync(() => update({ error }))
        const [fieldError] = error.fieldErrors?.title ?? []
        const [formError] = error.formErrors ?? []
        if (fieldError) problem.show(inputRef.current, say(fieldError))
        else if (formError) problem.show(saveRef.current, say(formError))
      })
    },
  })
  const length = useFormData(
    formId,
    (data) => titleLength(data.get(fields.title.name) ?? ''),
    { fallback: titleLength(current ?? '') },
  )
  const field = fields.title
  const fieldError = field.errors?.[0]
  const formError = form.errors?.[0]
  const showCount = titleCountVisible(length)
  const countId = `${field.id}-count`
  const close = () => {
    if (!pending) onClose()
  }
  return (
    <Dialog open onOpenChange={(open) => (open ? undefined : close())}>
      <DialogContent
        closeLabel={t('common.close')}
        aria-modal="true"
        className="sm:max-w-md"
        closeDisabled={pending}
        onCloseAutoFocus={(event) => {
          if (!opener?.isConnected) return
          event.preventDefault()
          opener.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{t('menu.rename')}</DialogTitle>
          <DialogDescription className="wrap-anywhere">
            {t('renameDialog.description', {
              title: displayTitle({
                name: file.fileName,
                derivedTitle: file.derivedTitle,
                titleOverride: file.titleOverride,
              }),
            })}
          </DialogDescription>
        </DialogHeader>
        <form {...submission.formProps(form.props)}>
          <Field data-invalid={fieldError ? true : undefined}>
            <FieldLabel htmlFor={field.id}>{t(labels.input)}</FieldLabel>
            <Input
              ref={inputRef}
              id={field.id}
              name={field.name}
              defaultValue={field.defaultValue}
              autoComplete="off"
              readOnly={pending}
              aria-invalid={fieldError ? true : undefined}
              aria-describedby={describedBy(
                field.descriptionId,
                showCount && countId,
                fieldError && field.errorId,
              )}
            />
            <div className="flex items-start justify-between gap-3">
              <FieldDescription id={field.descriptionId}>
                {t(labels.hint)}
              </FieldDescription>
              {showCount ? (
                <CharacterCounter
                  id={countId}
                  length={length}
                  max={MAX_TITLE_OVERRIDE_LENGTH}
                  className="shrink-0 pt-px"
                />
              ) : null}
            </div>
            {fieldError ? (
              <FieldError id={field.errorId} announce={false}>
                {say(fieldError)}
              </FieldError>
            ) : null}
          </Field>
          {formError ? (
            <FormProblem id={form.errorId} className="mt-4">
              {say(formError)}
            </FormProblem>
          ) : null}
          <p role="status" className="sr-only">
            {problem.announcement}
          </p>
          <DialogFooter className="mt-4">
            <Button
              type="button"
              variant="outline"
              aria-disabled={pending || undefined}
              className={`${lockedClassName} max-sm:min-h-11`}
              onClick={close}
            >
              {t('confirm.cancel')}
            </Button>
            <SubmitButton
              ref={saveRef}
              label={t('titleForm.save')}
              pendingLabel={t('titleForm.saving')}
              pending={pending}
              aria-describedby={formError ? form.errorId : undefined}
              className="max-sm:min-h-11"
            />
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  )
}

function ListMoveDialog({
  file,
  onOpenChange,
}: {
  file: FileRowData
  onOpenChange: (open: boolean) => void
}) {
  const revalidator = useRevalidator()
  return (
    <MoveShareableDialog
      open
      onOpenChange={onOpenChange}
      shareableId={file.id}
      shareableTitle={displayTitle({
        name: file.fileName,
        derivedTitle: file.derivedTitle,
        titleOverride: file.titleOverride,
      })}
      onMoved={() => revalidator.revalidate()}
    />
  )
}

function ListVisibilityDialog({
  file,
  open,
  onOpenChange,
  onSavingChange,
}: {
  file: FileRowData
  open: boolean
  onOpenChange: (open: boolean) => void
  onSavingChange: (saving: boolean) => void
}) {
  const { t } = useT()
  const contextFetcher = useFetcher<SharingContext>()
  const load = contextFetcher.load
  const fetcherState = contextFetcher.state
  const fetcherData = contextFetcher.data
  const endpoint = `/api/artifacts/${encodeURIComponent(file.id)}/sharing-context`
  const [started, setStarted] = useState(false)
  useEffect(() => {
    void load(endpoint)
  }, [endpoint, load])
  if (fetcherState === 'loading' && !started) setStarted(true)
  const failed = started && fetcherState === 'idle' && fetcherData == null
  if (failed) {
    return (
      <Dialog open={open} onOpenChange={onOpenChange}>
        <DialogContent
          closeLabel={t('common.close')}
          aria-modal="true"
          className="sm:max-w-md"
        >
          <DialogHeader>
            <DialogTitle>{t('vw.changeVisibility')}</DialogTitle>
          </DialogHeader>
          <p className="text-muted-foreground text-sm">
            {t('toast.sharingContextFailed')}
          </p>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => onOpenChange(false)}
            >
              {t('confirm.cancel')}
            </Button>
            <Button
              type="button"
              onClick={() => {
                setStarted(false)
                void load(endpoint)
              }}
            >
              {t('dialog.retry')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    )
  }
  const context = fetcherData ?? null
  if (!context) return null
  return (
    <VisibilityDialog
      open={open}
      onOpenChange={onOpenChange}
      onSavingChange={onSavingChange}
      shareableId={file.id}
      currentVisibility={context.visibility}
      availableVisibilities={context.availableVisibilities}
      workspaceHd={context.workspaceHd}
      projectBaseVisibility={context.projectBaseVisibility}
      owner={{
        id: file.ownerId,
        email: file.ownerEmail,
        name: file.ownerName,
        image: file.ownerImage,
        initial: file.ownerInitial,
      }}
      grants={context.grants}
      linkSharingAvailable={context.linkSharingAvailable}
      linkExpiresAt={context.linkExpiresAt}
      linkExpiryDefaultDays={context.linkExpiryDefaultDays}
      linkExpiryMaxDays={context.linkExpiryMaxDays}
      linkExpired={context.linkExpired}
      linkSuspended={context.linkSuspended ?? false}
      firstShareSlackChannel={context.firstShareSlackChannel}
    />
  )
}

function ListRemoveDialog({
  file,
  onOpenChange,
}: {
  file: FileRowData
  onOpenChange: (open: boolean) => void
}) {
  const { t } = useT()
  const revalidator = useRevalidator()
  return (
    <RemoveConfirmDialog
      open
      onOpenChange={onOpenChange}
      onConfirm={async () => {
        const response = await fetch(`/api/shareables/${file.id}`, {
          method: 'DELETE',
        }).catch(() => null)
        if (!response?.ok) {
          toast.error(t('toast.removeFailed'))
          return
        }
        onOpenChange(false)
        toast(t('toast.removed'))
        void revalidator.revalidate()
      }}
    />
  )
}
