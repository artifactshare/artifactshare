import { retentionSummary } from './retention-copy'
import type {
  NewCommentMessage,
  ViewerRevisitContext,
} from '~/lib/viewer-revisit'
import {
  CaretRightIcon,
  ClockCounterClockwiseIcon,
  PuzzlePieceIcon,
  XIcon,
} from '@phosphor-icons/react'
import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type RefObject,
} from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import { IconButton } from '~/components/app/icon-button'
import { useEventListener } from '~/hooks/use-event-listener'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { cn } from '~/lib/utils'
import { ReplaceVersionDropzone } from './replace-version-dropzone'
import type { VersionRow } from './version-history-types'
import { VersionRows } from './version-rows'

interface VersionWidgetProps {
  hidden?: boolean
  versions: ReadonlyArray<VersionRow>
  retention?: {
    limit: number | null
    editable: boolean
    publisherManaged?: boolean
    extraProtectedCurrentVersion?: boolean
  }
  canViewHistory?: boolean
  canReplaceFile?: boolean
  onSubmit?: (files: File[]) => void
  replaceMode?: 'single' | 'static_site'
  uploading?: boolean
  hasNewerVersion?: boolean
  onShowLatest?: () => void
  onOpenHistory: (returnFocusTo?: HTMLElement | null) => void
  revisitContext?: ViewerRevisitContext | null
  onCommentsOpen?: (
    returnFocusTo?: HTMLElement | null,
    requestedFilter?: 'all',
    newCommentMessages?: ReadonlyArray<NewCommentMessage>,
  ) => void
}

function usePopoverDismiss({
  open,
  hidden,
  rootRef,
  closePopover,
  dismissPopover,
}: {
  open: boolean
  hidden: boolean
  rootRef: RefObject<HTMLElement | null>
  closePopover: () => void
  dismissPopover: () => void
}) {
  const enabled = open && !hidden
  const target = enabled ? 'document' : null
  useEventListener(
    target,
    'keydown',
    (event) => {
      if (event.key !== 'Escape') return
      event.preventDefault()
      event.stopImmediatePropagation()
      closePopover()
    },
    { capture: true },
  )
  useEventListener(target, 'pointerdown', (event) => {
    const root = rootRef.current
    if (!root || root.contains(event.target as Node)) return
    closePopover()
  })
  // 成果物プレビューは iframe。本文クリックの pointerdown は親 document に
  // 届かないので上の pointerdown では拾えない。代わりにフォーカスが iframe へ
  // 移ったこと (= プレビューを触った合図) で閉じる。focus はプレビューに
  // 残したいので trigger へは戻さない。
  useEventListener(enabled ? 'window' : null, 'blur', () => {
    if (document.activeElement instanceof HTMLIFrameElement) dismissPopover()
  })
}

export function VersionWidget({
  hidden = false,
  versions,
  canViewHistory = true,
  retention,
  canReplaceFile = false,
  onSubmit,
  replaceMode = 'single',
  uploading = false,
  hasNewerVersion = false,
  onShowLatest,
  onOpenHistory,
  revisitContext,
  onCommentsOpen,
}: VersionWidgetProps) {
  const { locale, t } = useT()
  const popoverId = useId()
  const popoverTitleId = useId()
  const skillPopoverId = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const rootRef = useRef<HTMLElement>(null)
  const triggerRef = useRef<HTMLButtonElement>(null)
  const skillTriggerRef = useRef<HTMLButtonElement>(null)
  const closeButtonRef = useRef<HTMLButtonElement>(null)
  const [openPopover, setOpenPopover] = useState<'version' | 'skill' | null>(
    null,
  )
  const open = openPopover !== null
  const togglePopover = (which: 'version' | 'skill') =>
    setOpenPopover((current) => (current === which ? null : which))
  const dismissPopover = useCallback(() => setOpenPopover(null), [])
  const [localDropActive, setLocalDropActive] = useState(false)
  const [dismissedVersionFor, setDismissedVersionFor] = useState<string | null>(
    null,
  )
  const [dismissedCommentsFor, setDismissedCommentsFor] = useState<
    string | null
  >(null)
  const currentVersion = versions.find((version) => version.isCurrent)
  const displayedVersion =
    versions.find((version) => version.isDisplayed) ?? currentVersion
  const currentLabel = displayedVersion ? `v${displayedVersion.ordinal}` : 'v-'
  const displayedSkill = displayedVersion?.skill ?? null
  const { showVersionClue, showCommentClue } = versionRevisitClues(
    revisitContext,
    dismissedVersionFor,
    dismissedCommentsFor,
    hasNewerVersion,
    currentVersion?.id,
    Boolean(onCommentsOpen),
  )
  const popoverOpen = openPopover === 'version' && !hidden
  const skillPopoverOpen =
    openPopover === 'skill' && !hidden && displayedSkill !== null

  const submitFiles = (files: FileList | File[] | null) => {
    const list = Array.from(files ?? [])
    if (list.length === 0) {
      toast.error(t('upload.error.missingFile'))
      return
    }
    onSubmit?.(list)
  }

  const closePopover = useCallback(() => {
    const trigger = openPopover === 'skill' ? skillTriggerRef : triggerRef
    setOpenPopover(null)
    trigger.current?.focus()
  }, [openPopover])

  useLayoutEffect(() => {
    if (openPopover) closeButtonRef.current?.focus()
  }, [openPopover])

  usePopoverDismiss({ open, hidden, rootRef, closePopover, dismissPopover })

  if (!canViewHistory)
    return (
      <VersionActivityOnly
        hidden={hidden}
        hasNewerVersion={hasNewerVersion}
        onShowLatest={onShowLatest}
      />
    )

  return (
    <aside
      ref={rootRef}
      hidden={hidden}
      className="bottom-version-fab-bottom pointer-events-none fixed right-3 z-(--z-dropdown) flex max-w-(--width-version-panel) flex-col items-end gap-2"
      aria-label={t('vw.activityStatus')}
    >
      {popoverOpen ? (
        <div
          className="bg-background border-border pointer-events-auto flex w-[var(--width-version-panel)] origin-bottom-right flex-col gap-2 rounded-[var(--r-md)] border p-2 shadow-[var(--shadow-lg)]"
          id={popoverId}
          aria-labelledby={popoverTitleId}
        >
          <div className="flex items-center justify-between gap-2 px-0.5 pt-0 pl-2">
            <h2 id={popoverTitleId} className="m-0 text-sm font-semibold">
              {t('vw.versionHistoryReadonly')}
            </h2>
            <IconButton
              ref={closeButtonRef}
              type="button"
              icon={XIcon}
              size="md"
              aria-label={t('common.close')}
              onClick={closePopover}
            />
          </div>
          <VersionHistoryPreview retention={retention} versions={versions} />
          <Button
            type="button"
            variant="ghost"
            className="text-foreground h-touch-target justify-between gap-2 px-2 text-left font-normal"
            onClick={() => {
              setOpenPopover(null)
              onOpenHistory(triggerRef.current)
            }}
          >
            {t(
              retention?.editable
                ? 'vw.retentionOpenHistory'
                : 'history.viewAll',
            )}
            <CaretRightIcon size={16} aria-hidden="true" />
          </Button>
          {hasNewerVersion ? (
            <VersionUpdateNotice onShowLatest={onShowLatest} />
          ) : null}
          {canReplaceFile ? (
            <ReplaceVersionDropzone
              className="[&_[data-panel-dropzone]]:p-3"
              active={localDropActive}
              uploading={uploading}
              inputRef={inputRef}
              replaceMode={replaceMode}
              setLocalDropActive={setLocalDropActive}
              submitFiles={submitFiles}
              t={t}
            />
          ) : null}
        </div>
      ) : null}
      {skillPopoverOpen ? (
        <SkillPopover
          id={skillPopoverId}
          skill={displayedSkill}
          closeButtonRef={closeButtonRef}
          onClose={closePopover}
        />
      ) : null}
      <VersionRevisitClues
        showVersionClue={showVersionClue}
        showCommentClue={showCommentClue}
        revisitContext={revisitContext}
        onVersion={() => {
          setDismissedVersionFor(revisitContext!.entryCurrentVersionId)
          setOpenPopover('version')
        }}
        onComments={() => {
          setDismissedCommentsFor(revisitContext!.entryCurrentVersionId)
          onCommentsOpen?.(
            triggerRef.current,
            'all',
            revisitContext!.newCommentMessages,
          )
        }}
      />
      <div className="bg-background border-border pointer-events-auto inline-flex max-w-full min-w-0 items-stretch rounded-[var(--r-md)] border">
        {displayedSkill ? (
          <SkillChip
            ref={skillTriggerRef}
            skill={displayedSkill}
            open={skillPopoverOpen}
            popoverId={skillPopoverId}
            onToggle={() => togglePopover('skill')}
          />
        ) : null}
        <VersionChip
          ref={triggerRef}
          label={currentLabel}
          open={popoverOpen}
          popoverId={popoverId}
          hasNewerVersion={hasNewerVersion}
          onToggle={() => togglePopover('version')}
        />
      </div>
    </aside>
  )
}

function skillLabelVars(skill: NonNullable<VersionRow['skill']>) {
  return { name: skill.title, version: skill.version }
}

const versionChipSegmentClass =
  'text-muted-foreground hover:text-foreground inline-flex min-h-7 cursor-pointer items-center justify-center gap-1.5 rounded-[var(--r-md)] py-0 text-sm leading-(--lh-tight) shadow-none transition-[background,color,translate,opacity] duration-[var(--duration-fast)] ease-[ease,ease,ease,ease] active:translate-y-px [&_svg]:size-3.5'

function VersionChip({
  ref,
  label,
  open,
  popoverId,
  hasNewerVersion,
  onToggle,
}: {
  ref: RefObject<HTMLButtonElement | null>
  label: string
  open: boolean
  popoverId: string
  hasNewerVersion: boolean
  onToggle: () => void
}) {
  const { t } = useT()
  return (
    <button
      ref={ref}
      type="button"
      className={cn(
        versionChipSegmentClass,
        'pr-version-toggle-pad-end shrink-0 pl-2 font-semibold',
        open && 'text-foreground',
      )}
      aria-controls={open ? popoverId : undefined}
      aria-expanded={open}
      aria-label={t(
        hasNewerVersion
          ? 'vw.versionStatusWithUpdate'
          : 'vw.versionStatusWithVersion',
        { version: label },
      )}
      onClick={onToggle}
    >
      <ClockCounterClockwiseIcon aria-hidden="true" />
      <span>{label}</span>
      {hasNewerVersion ? (
        <strong className="text-link text-xs font-semibold">
          {t('history.updateShort')}
        </strong>
      ) : null}
    </button>
  )
}

function SkillChip({
  ref,
  skill,
  open,
  popoverId,
  onToggle,
}: {
  ref: RefObject<HTMLButtonElement | null>
  skill: NonNullable<VersionRow['skill']>
  open: boolean
  popoverId: string
  onToggle: () => void
}) {
  const { t } = useT()
  const label = t('vw.skillChip', skillLabelVars(skill))
  return (
    <button
      ref={ref}
      type="button"
      className={cn(
        versionChipSegmentClass,
        'border-border min-w-0 border-r px-2 font-normal',
        open && 'text-foreground',
      )}
      title={label}
      aria-label={label}
      aria-controls={open ? popoverId : undefined}
      aria-expanded={open}
      onClick={onToggle}
    >
      <PuzzlePieceIcon aria-hidden="true" className="shrink-0" />
      <span className="max-w-skill-chip-name truncate">{skill.title}</span>
    </button>
  )
}

const skillPlaces = {
  catalog: {
    href: (id: string) => `/skills/${id}`,
    label: 'vw.skillOpen',
  },
  file: { href: (id: string) => `/a/${id}`, label: 'vw.skillOpenFile' },
} as const satisfies Record<
  NonNullable<VersionRow['skill']>['opens'],
  { href: (id: string) => string; label: TKey }
>

function SkillPopover({
  id,
  skill,
  closeButtonRef,
  onClose,
}: {
  id: string
  skill: NonNullable<VersionRow['skill']>
  closeButtonRef: RefObject<HTMLButtonElement | null>
  onClose: () => void
}) {
  const { t } = useT()
  const titleId = useId()
  return (
    <div
      className="bg-background border-border pointer-events-auto flex w-[var(--width-version-panel)] origin-bottom-right flex-col gap-2 rounded-[var(--r-md)] border p-2 shadow-[var(--shadow-lg)]"
      id={id}
      aria-labelledby={titleId}
    >
      <div className="flex items-center justify-between gap-2 px-0.5 pt-0 pl-2">
        <h2 id={titleId} className="m-0 text-sm font-semibold">
          {t('vw.skillTitle')}
        </h2>
        <IconButton
          ref={closeButtonRef}
          type="button"
          icon={XIcon}
          size="md"
          aria-label={t('common.close')}
          onClick={onClose}
        />
      </div>
      <p className="m-0 px-2 text-sm">
        {t('vw.skillFollowed', skillLabelVars(skill))}
      </p>
      {skill.opens === 'catalog' ? (
        <p className="text-muted-foreground m-0 px-2 text-xs">
          {t('vw.skillRedoHint')}
        </p>
      ) : null}
      <Button
        asChild
        variant="ghost"
        className="text-foreground h-touch-target justify-between gap-2 px-2 text-left font-normal"
      >
        <Link to={skillPlaces[skill.opens].href(skill.id)}>
          {t(skillPlaces[skill.opens].label)}
          <CaretRightIcon size={16} aria-hidden="true" />
        </Link>
      </Button>
    </div>
  )
}

function VersionUpdateNotice({
  onShowLatest,
  announceSeparately = false,
}: {
  onShowLatest?: () => void
  announceSeparately?: boolean
}) {
  const { t } = useT()
  return (
    <div className="min-h-version-row border-border pointer-events-auto flex items-center justify-between gap-2 rounded-[var(--r-md)] border px-2 py-1.5 text-xs">
      <span aria-hidden={announceSeparately || undefined}>
        {t('history.updateAvailable')}
      </span>
      <Button
        type="button"
        size="sm"
        className="font-semibold"
        onClick={onShowLatest}
      >
        {t('history.showLatest')}
      </Button>
    </div>
  )
}

function versionRevisitClues(
  revisitContext: VersionWidgetProps['revisitContext'],
  dismissedVersionFor: string | null,
  dismissedCommentsFor: string | null,
  hasNewerVersion: boolean,
  currentVersionId: string | undefined,
  commentsAvailable: boolean,
) {
  const showVersionClue = Boolean(
    revisitContext?.version &&
    dismissedVersionFor !== revisitContext?.entryCurrentVersionId &&
    !hasNewerVersion &&
    revisitContext.entryCurrentVersionId === currentVersionId,
  )
  const showCommentClue = Boolean(
    revisitContext &&
    revisitContext.commentCount > 0 &&
    dismissedCommentsFor !== revisitContext.entryCurrentVersionId &&
    commentsAvailable,
  )

  return { showVersionClue, showCommentClue }
}

function VersionRevisitClues({
  showVersionClue,
  showCommentClue,
  revisitContext,
  onVersion,
  onComments,
}: {
  showVersionClue: boolean
  showCommentClue: boolean
  revisitContext: VersionWidgetProps['revisitContext']
  onVersion: () => void
  onComments: () => void
}) {
  const { t, tPlural, locale } = useT()
  if (!showVersionClue && !showCommentClue) return null
  return (
    <div className="pointer-events-none flex max-w-full flex-wrap justify-end gap-1.5">
      {showVersionClue ? (
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="pointer-events-auto text-sm font-normal shadow-sm"
          onClick={onVersion}
        >
          {revisitContext?.version?.kind === 'ordinal' ? (
            locale === 'ja' ? (
              <>
                v{revisitContext.version.from}
                <span aria-hidden="true"> → </span>
                <span className="sr-only"> から </span>v
                {revisitContext.version.to} に更新
              </>
            ) : (
              <>
                Updated v{revisitContext.version.from}
                <span aria-hidden="true"> → </span>
                <span className="sr-only"> to </span>v
                {revisitContext.version.to}
              </>
            )
          ) : (
            t('vw.revisitVersionFallback')
          )}
        </Button>
      ) : null}
      {showCommentClue ? (
        <Button
          data-revisit-comments
          type="button"
          variant="outline"
          size="sm"
          className="pointer-events-auto text-sm font-normal shadow-sm"
          onClick={onComments}
        >
          {tPlural('vw.revisitComments', revisitContext!.commentCount, {
            count:
              revisitContext!.commentCount > 99
                ? '99+'
                : String(revisitContext!.commentCount),
          })}
        </Button>
      ) : null}
    </div>
  )
}

function VersionActivityOnly({
  hidden,
  hasNewerVersion,
  onShowLatest,
}: Pick<VersionWidgetProps, 'hidden' | 'hasNewerVersion' | 'onShowLatest'>) {
  const { t } = useT()
  return (
    <>
      <div
        className="sr-only"
        role="status"
        aria-label={t('vw.activityStatus')}
      >
        {hasNewerVersion ? t('history.updateAvailable') : null}
      </div>
      <aside
        hidden={hidden || !hasNewerVersion}
        className="bottom-version-fab-bottom bg-background pointer-events-none fixed right-3 z-(--z-dropdown) flex max-w-(--width-version-panel) flex-col items-end gap-2 rounded-[var(--r-md)]"
        aria-label={t('vw.activityStatus')}
      >
        {hasNewerVersion ? (
          <VersionUpdateNotice onShowLatest={onShowLatest} announceSeparately />
        ) : null}
      </aside>
    </>
  )
}

export function VersionHistoryPreview({
  retention,
  versions,
}: Pick<VersionWidgetProps, 'retention' | 'versions'>) {
  const { t, locale } = useT()
  const retainVersions = retention?.limit
  return (
    <>
      {retention?.editable ? (
        <p className="text-muted-foreground m-0 px-2 text-xs">
          {retentionSummary(
            retainVersions ?? null,
            retention?.publisherManaged,
            t,
            retention?.extraProtectedCurrentVersion,
          )}
        </p>
      ) : null}
      <VersionRows
        versions={versions.slice(0, 3)}
        locale={locale}
        t={t}
        density="popover"
      />
    </>
  )
}
