import type { Ref } from 'react'
import { UploadSimpleIcon } from '@phosphor-icons/react'
import { PendingLabel } from '~/components/form/submit-button'
import { describedBy } from '~/lib/described-by'
import { cn } from '~/lib/utils'
import { filesFromDrop } from '~/lib/upload-drop-items'

const uploadDropzoneClassName = cn(
  'flex min-h-48 cursor-pointer flex-col items-center justify-center gap-2',
  'border-border-strong bg-muted text-foreground rounded-[var(--r-md)] border-2 border-dashed',
  'transition-[background,border-color,color] duration-100',
  'not-aria-disabled:not-aria-invalid:hover:border-link not-aria-disabled:not-aria-invalid:hover:text-link not-aria-disabled:not-aria-invalid:hover:bg-[color-mix(in_srgb,var(--link)_8%,var(--muted))]',
  'focus-visible:not-aria-invalid:border-ring focus-visible:ring-ring/50 focus-visible:ring-3 focus-visible:outline-none',
  'aria-invalid:border-destructive aria-invalid:ring-destructive/20 aria-disabled:cursor-progress',
  '[&>small]:text-muted-foreground [&_svg]:size-7 [&>small]:text-xs [&>small]:text-pretty [&>span]:text-base [&>span]:font-semibold',
)

interface UploadDropzoneProps {
  ref?: Ref<HTMLButtonElement>
  id: string
  dragOver: boolean
  busy: boolean
  busyLabel: string
  invalid: boolean
  problemId?: string
  noticeId?: string
  label: string
  help: string
  limits: string
  onOpenPicker: () => void
  onDragOverChange: (dragOver: boolean) => void
  onFiles: (files: FileList | File[]) => void
  onDropError: () => void
}

export function UploadDropzone({
  ref,
  id,
  dragOver,
  busy,
  busyLabel,
  invalid,
  problemId,
  noticeId,
  label,
  help,
  limits,
  onOpenPicker,
  onDragOverChange,
  onFiles,
  onDropError,
}: UploadDropzoneProps) {
  return (
    <button
      ref={ref}
      type="button"
      className={cn(
        uploadDropzoneClassName,
        dragOver &&
          !busy &&
          'border-link text-link bg-[color-mix(in_srgb,var(--link)_8%,var(--muted))]',
      )}
      aria-disabled={busy || undefined}
      aria-invalid={invalid || undefined}
      aria-labelledby={`${id}-label`}
      aria-describedby={describedBy(
        problemId,
        noticeId,
        `${id}-help`,
        `${id}-limits`,
      )}
      onClick={() => {
        if (!busy) onOpenPicker()
      }}
      onDragOver={(event) => {
        event.preventDefault()
        if (busy) event.dataTransfer.dropEffect = 'none'
        else onDragOverChange(true)
      }}
      onDragLeave={(event) => {
        const next = event.relatedTarget
        if (next instanceof Node && event.currentTarget.contains(next)) return
        onDragOverChange(false)
      }}
      onDrop={(event) => {
        event.preventDefault()
        onDragOverChange(false)
        if (busy) return
        const dataTransfer = event.dataTransfer
        const fallbackFiles = Array.from(dataTransfer.files)
        void filesFromDrop(dataTransfer)
          .then(onFiles, () =>
            fallbackFiles.length > 0 ? onFiles(fallbackFiles) : onDropError(),
          )
          .catch(onDropError)
      }}
    >
      <UploadSimpleIcon aria-hidden="true" />
      <span id={`${id}-label`} className="max-w-full px-4 wrap-anywhere">
        <PendingLabel label={label} pendingLabel={busyLabel} pending={busy} />
      </span>
      <small id={`${id}-help`}>{help}</small>
      <small id={`${id}-limits`} className="max-w-full px-4">
        {limits}
      </small>
    </button>
  )
}
