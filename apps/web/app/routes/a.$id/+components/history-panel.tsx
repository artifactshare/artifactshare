import { RetentionEditor } from './retention-editor'
import { ClockCounterClockwiseIcon, XIcon } from '@phosphor-icons/react'
import { useRef, useState, type RefObject } from 'react'
import { toast } from 'sonner'
import { SheetClose, SheetHeader, SheetTitle } from '@artifactshare/ui/sheet'
import { IconButton } from '@artifactshare/ui/icon-button'
import { useT } from '~/hooks/use-t'
import type { Locale } from '~/i18n/messages'
import { ReplaceVersionDropzone } from './replace-version-dropzone'
import type { VersionRow } from './version-history-types'
import { VersionRows } from './version-rows'
import { AppSidePanel } from '~/components/app/app-side-panel'
import { restoreViewerPanelFocus } from './viewer-dom'
import { lockedClassName } from '@artifactshare/ui/locked-class-name'

export type { VersionRow } from './version-history-types'
export { VersionWidget } from './version-widget'

interface HistoryPanelProps {
  artifactId?: string
  canChangeRetention?: boolean
  publisherManaged?: boolean
  extraProtectedCurrentVersion?: boolean
  retainVersions?: number | null
  versions: ReadonlyArray<VersionRow>
  open: boolean
  onOpenChange: (open: boolean) => void
  canReplaceFile?: boolean
  onSubmit?: (files: File[]) => void
  replaceMode?: 'single' | 'static_site'
  uploading?: boolean
  dropActive?: boolean
  returnFocusRef?: RefObject<HTMLElement | null>
  collapsedFallbackRef?: RefObject<HTMLElement | null>
  topbarCollapsed?: boolean
}

export function HistoryPanel({
  versions,
  retainVersions,
  publisherManaged,
  extraProtectedCurrentVersion,
  artifactId,
  canChangeRetention,
  open,
  onOpenChange,
  canReplaceFile = false,
  onSubmit,
  replaceMode = 'single',
  uploading = false,
  dropActive = false,
  returnFocusRef,
  collapsedFallbackRef,
  topbarCollapsed = false,
}: HistoryPanelProps) {
  const { locale, t } = useT()
  const inputRef = useRef<HTMLInputElement>(null)
  const [localDropActive, setLocalDropActive] = useState(false)
  const [retentionPending, setRetentionPending] = useState(false)
  const active = dropActive || localDropActive

  const submitFiles = (files: FileList | File[] | null) => {
    const list = Array.from(files ?? [])
    if (list.length === 0) {
      toast.error(t('upload.error.missingFile'))
      return
    }
    onSubmit?.(list)
  }

  const titleKey = canReplaceFile
    ? 'vw.versionHistory'
    : 'vw.versionHistoryReadonly'

  return (
    <AppSidePanel
      open={open}
      onOpenChange={(next) => {
        if (next || !retentionPending) onOpenChange(next)
      }}
      onEscapeKeyDown={(event) => {
        const target = event.target instanceof Element ? event.target : null
        if (
          retentionPending ||
          target?.closest('[data-retention-editor="open"]')
        )
          event.preventDefault()
      }}
      onCloseAutoFocus={(event) => {
        event.preventDefault()
        restoreViewerPanelFocus({
          returnFocusRef,
          collapsedFallbackRef,
          topbarCollapsed,
        })
      }}
      topbar={topbarCollapsed ? 'none' : 'viewer'}
      className="max-sheet:h-[var(--height-history-panel-sheet)]"
      aria-describedby={undefined}
    >
      <SheetHeader>
        <SheetTitle>
          <ClockCounterClockwiseIcon size={16} aria-hidden="true" />
          <span>{t(titleKey)}</span>
        </SheetTitle>
        <SheetClose asChild>
          <IconButton
            type="button"
            icon={XIcon}
            size="md"
            aria-label={t('common.close')}
            aria-disabled={retentionPending || undefined}
            className={lockedClassName}
          />
        </SheetClose>
      </SheetHeader>
      <HistoryPanelBody
        artifactId={artifactId}
        canChangeRetention={canChangeRetention}
        retainVersions={retainVersions}
        publisherManaged={publisherManaged}
        extraProtectedCurrentVersion={extraProtectedCurrentVersion}
        versions={versions}
        canReplaceFile={canReplaceFile}
        active={active}
        uploading={uploading}
        inputRef={inputRef}
        replaceMode={replaceMode}
        setLocalDropActive={setLocalDropActive}
        submitFiles={submitFiles}
        locale={locale}
        t={t}
        onRetentionPendingChange={setRetentionPending}
      />
    </AppSidePanel>
  )
}

export function HistoryPanelBody({
  versions,
  retainVersions,
  publisherManaged,
  extraProtectedCurrentVersion,
  artifactId,
  canChangeRetention,
  canReplaceFile,
  active,
  uploading,
  inputRef,
  replaceMode,
  setLocalDropActive,
  submitFiles,
  locale,
  t,
  onRetentionPendingChange,
}: {
  artifactId?: string
  canChangeRetention?: boolean
  publisherManaged?: boolean
  extraProtectedCurrentVersion?: boolean
  retainVersions?: number | null
  versions: ReadonlyArray<VersionRow>
  canReplaceFile: boolean
  active: boolean
  uploading: boolean
  inputRef: RefObject<HTMLInputElement | null>
  replaceMode: 'single' | 'static_site'
  setLocalDropActive: (active: boolean) => void
  submitFiles: (files: FileList | File[] | null) => void
  locale: Locale
  t: ReturnType<typeof useT>['t']
  onRetentionPendingChange?: (pending: boolean) => void
}) {
  return (
    <>
      <div className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-3.5">
        {canChangeRetention && artifactId ? (
          <RetentionEditor
            key={artifactId}
            artifactId={artifactId}
            retainVersions={retainVersions ?? null}
            versionCount={
              versions.filter(
                (version) => !publisherManaged || version.scheduledUpdate,
              ).length
            }
            publisherManaged={publisherManaged}
            extraProtectedCurrentVersion={extraProtectedCurrentVersion}
            onPendingChange={onRetentionPendingChange}
          />
        ) : null}
        <VersionRows versions={versions} locale={locale} t={t} />
      </div>

      {canReplaceFile ? (
        <ReplaceVersionDropzone
          className="border-divider bg-card sheet:p-3.5 shrink-0 border-t p-2"
          compactOnMobile
          active={active}
          uploading={uploading}
          inputRef={inputRef}
          replaceMode={replaceMode}
          setLocalDropActive={setLocalDropActive}
          submitFiles={submitFiles}
          t={t}
        />
      ) : null}
    </>
  )
}
