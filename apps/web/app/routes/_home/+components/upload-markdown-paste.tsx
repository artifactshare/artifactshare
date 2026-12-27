import { useId, type ReactNode, type Ref } from 'react'
import { Button } from '~/components/ui/button'
import { Field, FieldDescription, FieldLabel } from '~/components/ui/field'
import { Textarea } from '~/components/ui/textarea'
import { useT } from '~/hooks/use-t'
import { describedBy } from '~/lib/described-by'
import { submitOnModEnter } from '~/lib/submit-on-mod-enter'

const uploadMarkdownClassName =
  'field-sizing-fixed max-h-64 resize-y scroll-my-4'

interface UploadMarkdownPasteProps {
  ref?: Ref<HTMLTextAreaElement>
  markdown: string
  busy: boolean
  invalid: boolean
  problemId?: string
  noticeId?: string
  onMarkdownChange: (markdown: string) => void
  onSubmit: () => void
  children: ReactNode
}

export function UploadMarkdownPaste({
  ref,
  markdown,
  busy,
  invalid,
  problemId,
  noticeId,
  onMarkdownChange,
  onSubmit,
  children,
}: UploadMarkdownPasteProps) {
  const { t } = useT()
  const id = useId()
  return (
    <form
      className="grid gap-4"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <Field data-invalid={invalid || undefined}>
        <FieldLabel htmlFor={id}>{t('upload.paste.label')}</FieldLabel>
        <Textarea
          ref={ref}
          id={id}
          rows={8}
          className={uploadMarkdownClassName}
          value={markdown}
          readOnly={busy}
          spellCheck={false}
          aria-invalid={invalid || undefined}
          aria-describedby={describedBy(problemId, noticeId, `${id}-hint`)}
          onChange={(event) => onMarkdownChange(event.currentTarget.value)}
          onKeyDown={submitOnModEnter}
        />
        <FieldDescription id={`${id}-hint`} className="text-xs text-pretty">
          {t('upload.paste.hint')}
        </FieldDescription>
      </Field>
      {children}
    </form>
  )
}

export function UploadMarkdownSubmit({ pending }: { pending: boolean }) {
  const { t } = useT()
  return (
    <Button
      type="submit"
      aria-keyshortcuts="Meta+Enter Control+Enter"
      pending={pending}
      pendingLabel={t('upload.paste.submitting')}
      className="max-sm:min-h-11"
    >
      {t('upload.paste.submit')}
    </Button>
  )
}
