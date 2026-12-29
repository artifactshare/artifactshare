import {
  Suspense,
  use,
  useCallback,
  useImperativeHandle,
  useRef,
  type DragEvent,
} from 'react'
import {
  FileArrowUpIcon,
  FolderOpenIcon,
  UploadSimpleIcon,
  XIcon,
} from '@phosphor-icons/react'
import { FileTypeIcon } from '~/components/app/file-type-icon'
import type { MarkdownFieldProps } from '~/components/markdown-editor/markdown-editor'
import { Button } from '@artifactshare/ui/button'
import { useT } from '~/hooks/use-t'
import { detectArtifactType } from '~/lib/artifact-type'
import { configureDirectoryInput } from '~/lib/directory-input'
import { formatBytes } from '~/lib/format'
import { lockedClassName } from '@artifactshare/ui/locked-class-name'
import type { ArtifactKind } from '~/lib/shareable-types'
import {
  ACCEPTED_FILE_UPLOAD_TYPES,
  ACCEPTED_SITE_UPLOAD_TYPES,
  isStaticSiteUpload,
} from '~/lib/upload-artifact-validation'
import { filesFromDrop } from '~/lib/upload-drop-items'
import { ACCEPTED_IMAGE_TYPES, imageMarkdown } from '~/lib/pasted-images'
import { cn } from '@artifactshare/ui/utils'

const loadMarkdownEditor = lazyModule(
  () => import('~/components/markdown-editor/markdown-editor'),
)

function lazyModule<Module>(load: () => Promise<Module>) {
  let loading: Promise<Module | null> | undefined
  return () => (loading ??= load().catch(() => null))
}

export const markdownFieldReady = () => loadMarkdownEditor()

export function UploadMarkdownField(props: MarkdownFieldProps) {
  return (
    <Suspense
      fallback={
        <div aria-busy="true" className="min-h-0 flex-1" data-slot="loading" />
      }
    >
      <LoadedMarkdownField {...props} />
    </Suspense>
  )
}

function LoadedMarkdownField(props: MarkdownFieldProps) {
  const editor = use(loadMarkdownEditor())
  return editor ? (
    <editor.MarkdownEditor {...props} />
  ) : (
    <PlainMarkdownField {...props} />
  )
}

function PlainMarkdownField({
  ref,
  markdown,
  busy,
  invalid,
  describedBy,
  placeholder,
  onMarkdownChange,
  onFiles,
}: MarkdownFieldProps) {
  const { t } = useT()
  const fieldRef = useRef<HTMLTextAreaElement>(null)
  useImperativeHandle(ref, () => ({
    leaveInnerField: () => false,
    get element() {
      return fieldRef.current
    },
    insertImages: (paths) => {
      const field = fieldRef.current
      if (!field) return
      insertText(
        field,
        imageMarkdown(
          paths,
          field.value.slice(0, field.selectionStart),
          field.value.slice(field.selectionEnd),
        ),
      )
    },
  }))
  return (
    <textarea
      ref={fieldRef}
      value={markdown}
      readOnly={busy}
      spellCheck={false}
      aria-label={t('upload.paste.label')}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      placeholder={placeholder}
      className={cn(
        'placeholder:text-faint caret-link min-h-0 flex-1 resize-none bg-transparent px-5 py-4 text-sm leading-6 outline-none',
        'read-only:text-muted-foreground max-nav:px-4 max-nav:text-base max-nav:leading-7',
      )}
      onChange={(event) => onMarkdownChange(event.currentTarget.value)}
      onPaste={(event) => {
        const { files } = event.clipboardData
        if (
          files.length === 0 ||
          event.clipboardData.getData('text/plain').trim() !== ''
        )
          return
        event.preventDefault()
        onFiles(files)
      }}
    />
  )
}

const UNDOABLE_INSERT_LIMIT = 20_000

function insertText(field: HTMLTextAreaElement, text: string) {
  if (!field.isConnected || field.readOnly) return
  field.blur()
  field.focus()
  if (
    text.length <= UNDOABLE_INSERT_LIMIT &&
    document.execCommand('insertText', false, text)
  )
    return
  field.setRangeText(text, field.selectionStart, field.selectionEnd, 'end')
  field.dispatchEvent(new Event('input', { bubbles: true }))
}

const KIND = {
  html: 'html_page',
  md: 'markdown_page',
  pdf: 'pdf',
  video: 'video',
} as const satisfies Record<string, ArtifactKind>

export function describeFiles(files: File[]) {
  const size = files.reduce((total, file) => total + file.size, 0)
  const [first] = files
  if (!isStaticSiteUpload(files)) {
    const type = first ? detectArtifactType(first.type, first.name) : null
    return {
      name: first?.name ?? '',
      kind: type ? KIND[type] : null,
      size,
      count: null,
    }
  }
  const root = first?.webkitRelativePath.split('/')[0]
  return {
    name: root || (first?.name ?? ''),
    kind: 'static_site' as const,
    size,
    count: files.length,
  }
}

export function UploadPickedFiles({
  nameId,
  files,
  busy,
  onClear,
}: {
  nameId: string
  files: File[]
  busy: boolean
  onClear: () => void
}) {
  const { t } = useT()
  const { name, kind, size, count } = describeFiles(files)
  return (
    <div className="flex min-h-0 flex-1 flex-col items-center justify-center px-5 text-center">
      <FileTypeIcon kind={kind} size="lg" />
      <p
        id={nameId}
        className="mt-4 line-clamp-2 max-w-full text-base font-semibold wrap-anywhere"
      >
        {name}
      </p>
      <p className="text-muted-foreground mt-1 text-xs tabular-nums">
        {count === null ? null : (
          <>{t('upload.dialog.fileCount', { n: count })} · </>
        )}
        {formatBytes(size)}
      </p>
      <Button
        type="button"
        variant="outline"
        aria-disabled={busy || undefined}
        aria-describedby={nameId}
        className={cn(lockedClassName, 'max-nav:h-11 mt-5')}
        onClick={onClear}
      >
        <XIcon aria-hidden="true" />
        {t('upload.dialog.clear')}
      </Button>
    </div>
  )
}

export function UploadPickers({
  onFiles,
}: {
  onFiles: (files: FileList) => void
}) {
  const { t } = useT()
  const fileRef = useRef<HTMLInputElement>(null)
  const folderRef = useRef<HTMLInputElement>(null)
  const setFolderRef = useCallback((element: HTMLInputElement | null) => {
    folderRef.current = element
    configureDirectoryInput(element)
  }, [])
  const pick = (input: HTMLInputElement) => {
    if (input.files) onFiles(input.files)
    input.value = ''
  }
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        className="text-muted-foreground max-nav:size-11"
        onClick={() => fileRef.current?.click()}
      >
        <FileArrowUpIcon aria-hidden="true" className="max-nav:size-5 size-4" />
        <span className="max-nav:sr-only">{t('upload.dialog.pickFile')}</span>
      </Button>
      <Button
        type="button"
        variant="ghost"
        className="text-muted-foreground max-nav:size-11"
        onClick={() => folderRef.current?.click()}
      >
        <FolderOpenIcon aria-hidden="true" className="max-nav:size-5 size-4" />
        <span className="max-nav:sr-only">{t('upload.dialog.pickFolder')}</span>
      </Button>
      <input
        ref={fileRef}
        className="hidden"
        type="file"
        multiple
        aria-label={t('picker.title')}
        accept={`${ACCEPTED_FILE_UPLOAD_TYPES},${ACCEPTED_IMAGE_TYPES}`}
        onChange={(event) => pick(event.currentTarget)}
      />
      <input
        ref={setFolderRef}
        className="hidden"
        type="file"
        aria-label={t('upload.pick.folder')}
        multiple
        accept={ACCEPTED_SITE_UPLOAD_TYPES}
        onChange={(event) => pick(event.currentTarget)}
      />
    </>
  )
}

export function UploadDropCue() {
  const { t } = useT()
  return (
    <div className="bg-popover pointer-events-none absolute inset-0 z-10 p-3">
      <div className="border-link text-link flex h-full flex-col items-center justify-center gap-3 rounded-lg border-2 border-dashed bg-[color-mix(in_srgb,var(--link)_6%,transparent)] text-base font-semibold">
        <UploadSimpleIcon size={28} aria-hidden="true" />
        {t('upload.dialog.drop')}
      </div>
    </div>
  )
}

export function useFileDrop({
  locked,
  onDragOverChange,
  onFiles,
  onDropError,
}: {
  locked: boolean
  onDragOverChange: (dragOver: boolean) => void
  onFiles: (files: File[]) => void
  onDropError: () => void
}) {
  const carriesFiles = (event: DragEvent) =>
    event.dataTransfer.types.includes('Files')
  return {
    onDragOver: (event: DragEvent) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      if (locked) event.dataTransfer.dropEffect = 'none'
      else onDragOverChange(true)
    },
    onDragLeave: (event: DragEvent) => {
      const next = event.relatedTarget
      if (next instanceof Node && event.currentTarget.contains(next)) return
      onDragOverChange(false)
    },
    onDrop: (event: DragEvent) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      onDragOverChange(false)
      if (locked) return
      const fallback = Array.from(event.dataTransfer.files)
      void filesFromDrop(event.dataTransfer)
        .then(onFiles, () =>
          fallback.length > 0 ? onFiles(fallback) : onDropError(),
        )
        .catch(onDropError)
    },
  }
}
