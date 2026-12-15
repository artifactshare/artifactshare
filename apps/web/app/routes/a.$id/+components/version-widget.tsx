import { retentionSummary } from './retention-copy'
import type {
  NewCommentMessage,
  ViewerRevisitContext,
} from '~/lib/viewer-revisit'
import {
  ArrowSquareOutIcon,
  CaretRightIcon,
  ClockCounterClockwiseIcon,
  DotsSixVerticalIcon,
  PuzzlePieceIcon,
  XIcon,
} from '@phosphor-icons/react'
import {
  useCallback,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type RefObject,
} from 'react'
import { Link } from 'react-router'
import { toast } from 'sonner'
import { Button } from '~/components/ui/button'
import { IconButton } from '~/components/app/icon-button'
import { useEventListener } from '~/hooks/use-event-listener'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import { SKILL_USE_PATH, skillStarter } from '~/lib/skill-starters'
import { cn } from '~/lib/utils'
import type { VersionSkillLabel } from '~/services/skill/skill-read.server'
import {
  isShowcaseOf,
  SKILL_SHOWCASE_URLS,
} from '~/routes/_protected/+lib/skill-starters'
import { ReplaceVersionDropzone } from './replace-version-dropzone'
import type { VersionRow } from './version-history-types'
import { skillText, VersionRows } from './version-rows'

interface VersionWidgetProps {
  hidden?: boolean
  versions: ReadonlyArray<VersionRow>
  skill?: VersionSkillLabel | null
  artifactId?: string
  appOrigin?: string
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

type FabSpot = {
  side: 'left' | 'right'
  edge: 'top' | 'bottom'
  offset: number
}

const FAB_DRAG_THRESHOLD = 6
const FAB_KEY_STEP = 48
const fabKeySteps: Partial<Record<string, [number, number]>> = {
  ArrowUp: [0, -FAB_KEY_STEP],
  ArrowDown: [0, FAB_KEY_STEP],
  ArrowLeft: [-1, 0],
  ArrowRight: [1, 0],
}

function fabInset() {
  return Number.parseFloat(
    getComputedStyle(document.documentElement).getPropertyValue(
      '--spacing-version-fab-bottom',
    ),
  )
}

function fabSpotFor(pill: DOMRect, dx: number, dy: number): FabSpot {
  const inset = fabInset()
  const topbarBottoms = Array.from(
    document.querySelectorAll(
      '#viewer-topbar, [aria-controls="viewer-topbar"]',
    ),
    (element) => element.getBoundingClientRect().bottom,
  )
  const top = Math.min(
    Math.max(pill.top + dy, Math.max(0, ...topbarBottoms) + inset),
    window.innerHeight - inset - pill.height,
  )
  const side =
    pill.left + pill.width / 2 + dx < window.innerWidth / 2 ? 'left' : 'right'
  return top + pill.height / 2 < window.innerHeight / 2
    ? { side, edge: 'top', offset: top }
    : { side, edge: 'bottom', offset: window.innerHeight - top - pill.height }
}

function useFabPlacement(
  pillRef: RefObject<HTMLDivElement | null>,
  hidden: boolean,
  shownOnPhone: boolean,
) {
  const [spot, setSpot] = useState<FabSpot | null>(null)
  const [drag, setDrag] = useState<{ x: number; y: number } | null>(null)
  const pressRef = useRef<{
    id: number
    x: number
    y: number
    dragging: boolean
  } | null>(null)
  const draggedRef = useRef(false)
  const moveBy = (dx: number, dy: number) => {
    const pill = pillRef.current
    if (pill) setSpot(fabSpotFor(pill.getBoundingClientRect(), dx, dy))
  }
  useEventListener(spot && !hidden ? 'window' : null, 'resize', () =>
    moveBy(0, 0),
  )
  const pillProps = {
    className: cn(
      'bg-background border-border pointer-events-auto inline-flex max-w-full min-w-0 touch-none items-stretch rounded-[var(--r-md)] border select-none',
      !shownOnPhone && 'max-phone:hidden',
      drag && 'cursor-grabbing *:cursor-grabbing',
    ),
    onPointerDown: (event) => {
      draggedRef.current = false
      if (event.button !== 0 || !(event.target instanceof Element)) return
      event.target.setPointerCapture(event.pointerId)
      pressRef.current = {
        id: event.pointerId,
        x: event.clientX,
        y: event.clientY,
        dragging: false,
      }
    },
    onPointerMove: (event) => {
      const press = pressRef.current
      if (press?.id !== event.pointerId) return
      const x = event.clientX - press.x
      const y = event.clientY - press.y
      if (!press.dragging && Math.hypot(x, y) < FAB_DRAG_THRESHOLD) return
      press.dragging = true
      setDrag({ x, y })
    },
    onPointerUp: (event) => {
      const press = pressRef.current
      pressRef.current = null
      if (!press?.dragging) return
      draggedRef.current = true
      moveBy(
        event.clientX - press.x - (drag?.x ?? 0),
        event.clientY - press.y - (drag?.y ?? 0),
      )
      setDrag(null)
    },
    onPointerCancel: () => {
      pressRef.current = null
      setDrag(null)
    },
    onClickCapture: (event) => {
      if (!draggedRef.current) return
      draggedRef.current = false
      event.preventDefault()
      event.stopPropagation()
    },
  } satisfies ComponentProps<'div'>
  return { spot, setSpot, drag, moveBy, pillProps }
}

function fabAsideLayout(
  spot: FabSpot | null,
  drag: { x: number; y: number } | null,
) {
  return {
    className: cn(
      'pointer-events-none fixed z-(--z-dropdown) flex max-w-(--width-version-panel) gap-2',
      spot?.side === 'left' ? 'left-3 items-start' : 'right-3 items-end',
      spot?.edge === 'top' ? 'flex-col-reverse' : 'flex-col',
      !spot && 'bottom-version-fab-bottom',
    ),
    style: {
      top: spot?.edge === 'top' ? spot.offset : undefined,
      bottom: spot?.edge === 'bottom' ? spot.offset : undefined,
      translate: drag ? `${drag.x}px ${drag.y}px` : undefined,
    },
  }
}

function commentsReturnTarget(versionChip: HTMLElement | null) {
  return versionChip?.checkVisibility()
    ? versionChip
    : document.querySelector<HTMLElement>('[data-viewer-comments-entry]')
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
  skill = null,
  artifactId,
  appOrigin,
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
  const pillRef = useRef<HTMLDivElement>(null)
  const { spot, setSpot, drag, moveBy, pillProps } = useFabPlacement(
    pillRef,
    hidden,
    skill !== null,
  )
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
  const { showVersionClue, showCommentClue } = versionRevisitClues(
    revisitContext,
    dismissedVersionFor,
    dismissedCommentsFor,
    hasNewerVersion,
    currentVersion?.id,
    Boolean(onCommentsOpen),
  )
  const popoverOpen = openPopover === 'version' && !hidden
  const skillPopoverOpen = openPopover === 'skill' && !hidden && skill !== null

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

  if (!canViewHistory && skill === null)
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
      {...fabAsideLayout(spot, drag)}
      aria-label={t('vw.activityStatus')}
    >
      {popoverOpen ? (
        <div
          className={versionPopoverClass}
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
          <FabMoveActions
            spot={spot}
            onMove={(next) => {
              closePopover()
              setSpot(next)
            }}
          />
        </div>
      ) : null}
      {skillPopoverOpen ? (
        <SkillPopover
          id={skillPopoverId}
          skill={skill}
          artifactId={artifactId}
          appOrigin={appOrigin}
          closeButtonRef={closeButtonRef}
          onClose={closePopover}
        />
      ) : null}
      <VersionRevisitClues
        spot={spot}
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
            commentsReturnTarget(triggerRef.current),
            'all',
            revisitContext!.newCommentMessages,
          )
        }}
        onDismiss={() => {
          setDismissedVersionFor(revisitContext!.entryCurrentVersionId)
          setDismissedCommentsFor(revisitContext!.entryCurrentVersionId)
        }}
      />
      <SignedOutUpdateNotice
        shown={!canViewHistory}
        hasNewerVersion={hasNewerVersion}
        onShowLatest={onShowLatest}
      />
      <PhoneUpdateNotice
        hasNewerVersion={hasNewerVersion}
        onShowLatest={onShowLatest}
      />
      <div ref={pillRef} {...pillProps}>
        <FabGrip onMove={moveBy} />
        {skill ? (
          <SkillChip
            ref={skillTriggerRef}
            skill={skill}
            alone={!canViewHistory}
            open={skillPopoverOpen}
            popoverId={skillPopoverId}
            onToggle={() => togglePopover('skill')}
          />
        ) : null}
        <VersionChip
          ref={triggerRef}
          shown={canViewHistory}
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

const versionPopoverClass =
  'bg-background border-border pointer-events-auto flex w-[var(--width-version-panel)] flex-col gap-2 rounded-[var(--r-md)] border p-2 shadow-[var(--shadow-lg)]'

const versionChipSegmentClass =
  'text-muted-foreground hover:text-foreground pointer-coarse:min-h-touch-target inline-flex min-h-7 cursor-pointer items-center justify-center gap-1.5 rounded-[var(--r-md)] py-0 text-sm leading-(--lh-tight) shadow-none transition-[background,color,translate,opacity] duration-[var(--duration-fast)] ease-[ease,ease,ease,ease] active:translate-y-px [&_svg]:size-3.5'

function FabGrip({ onMove }: { onMove: (dx: number, dy: number) => void }) {
  const { t } = useT()
  return (
    <button
      type="button"
      className={cn(
        versionChipSegmentClass,
        'max-phone:hidden cursor-grab px-0.5 active:cursor-grabbing',
      )}
      aria-label={t('vw.fabMove')}
      aria-keyshortcuts="ArrowUp ArrowDown ArrowLeft ArrowRight"
      onKeyDown={(event) => {
        const step = fabKeySteps[event.key]
        if (!step) return
        event.preventDefault()
        onMove(step[0] * window.innerWidth, step[1])
      }}
    >
      <DotsSixVerticalIcon weight="bold" aria-hidden="true" />
    </button>
  )
}

function FabMoveActions({
  spot,
  onMove,
}: {
  spot: FabSpot | null
  onMove: (spot: FabSpot | null) => void
}) {
  const { t } = useT()
  const onRight = (spot?.side ?? 'right') === 'right'
  const actionClass = 'text-muted-foreground h-touch-target px-2 font-normal'
  return (
    <div className="max-phone:hidden flex flex-wrap gap-1">
      <Button
        type="button"
        variant="ghost"
        className={actionClass}
        onClick={() =>
          onMove(
            onRight
              ? { side: 'left', edge: 'bottom', offset: fabInset() }
              : null,
          )
        }
      >
        {t(onRight ? 'vw.fabToLeft' : 'vw.fabToRight')}
      </Button>
      {spot?.side === 'right' ? (
        <Button
          type="button"
          variant="ghost"
          className={actionClass}
          onClick={() => onMove(null)}
        >
          {t('vw.fabReset')}
        </Button>
      ) : null}
    </div>
  )
}

function PhoneUpdateNotice({
  hasNewerVersion,
  onShowLatest,
}: Pick<VersionWidgetProps, 'hasNewerVersion' | 'onShowLatest'>) {
  const { t } = useT()
  const [dismissed, setDismissed] = useState(false)
  if (!hasNewerVersion || dismissed) return null
  return (
    <div className="max-phone:flex hidden items-center gap-1">
      <VersionUpdateNotice onShowLatest={onShowLatest} />
      <IconButton
        type="button"
        icon={XIcon}
        size="md"
        className="bg-background pointer-events-auto"
        aria-label={t('vw.dismissNotice')}
        onClick={() => setDismissed(true)}
      />
    </div>
  )
}

function VersionChip({
  ref,
  shown,
  label,
  open,
  popoverId,
  hasNewerVersion,
  onToggle,
}: {
  ref: RefObject<HTMLButtonElement | null>
  shown: boolean
  label: string
  open: boolean
  popoverId: string
  hasNewerVersion: boolean
  onToggle: () => void
}) {
  const { t } = useT()
  if (!shown) return null
  return (
    <button
      ref={ref}
      type="button"
      className={cn(
        versionChipSegmentClass,
        'pr-version-toggle-pad-end max-phone:hidden shrink-0 pl-2 font-semibold',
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
  alone,
  open,
  popoverId,
  onToggle,
}: {
  ref: RefObject<HTMLButtonElement | null>
  skill: VersionSkillLabel
  alone: boolean
  open: boolean
  popoverId: string
  onToggle: () => void
}) {
  const { t } = useT()
  const text = skillText(skill, t)
  return (
    <button
      ref={ref}
      type="button"
      className={cn(
        versionChipSegmentClass,
        'border-border min-w-0 px-2 font-normal',
        !alone && 'phone:border-r',
        open && 'text-foreground',
      )}
      title={text.chipLabel}
      aria-label={text.chipLabel}
      aria-controls={open ? popoverId : undefined}
      aria-expanded={open}
      onClick={onToggle}
    >
      <PuzzlePieceIcon aria-hidden="true" className="shrink-0" />
      <span className="max-w-skill-chip-name max-phone:hidden truncate">
        {text.name}
      </span>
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
  Exclude<VersionSkillLabel['kind'], 'official'>,
  { href: (id: string) => string; label: TKey }
>

const skillRowClass =
  'text-foreground h-touch-target justify-between gap-2 px-2 text-left font-normal'

function SkillPopover({
  id,
  skill,
  artifactId,
  appOrigin,
  closeButtonRef,
  onClose,
}: {
  id: string
  skill: VersionSkillLabel
  artifactId: string | undefined
  appOrigin: string | undefined
  closeButtonRef: RefObject<HTMLButtonElement | null>
  onClose: () => void
}) {
  const { t } = useT()
  const titleId = useId()
  return (
    <div className={versionPopoverClass} id={id} aria-labelledby={titleId}>
      <div className="flex items-center justify-between gap-2 px-0.5 pt-0 pl-2">
        <h2 id={titleId} className="m-0 text-sm font-semibold">
          {t(
            skill.kind === 'official'
              ? 'vw.skillOfficialTitle'
              : 'vw.skillTitle',
          )}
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
      {skill.kind === 'official' ? (
        <OfficialSkillRows
          skill={skill}
          artifactId={artifactId}
          appOrigin={appOrigin}
        />
      ) : (
        <>
          <p className="m-0 px-2 text-sm">
            {t('vw.skillFollowed', {
              name: skill.title,
              version: skill.version,
            })}
          </p>
          {skill.kind === 'catalog' ? (
            <p className="text-muted-foreground m-0 px-2 text-xs">
              {t('vw.skillRedoHint')}
            </p>
          ) : null}
          <Button asChild variant="ghost" className={skillRowClass}>
            <Link to={skillPlaces[skill.kind].href(skill.id)}>
              {t(skillPlaces[skill.kind].label)}
              <CaretRightIcon size={16} aria-hidden="true" />
            </Link>
          </Button>
        </>
      )}
    </div>
  )
}

function OfficialSkillRows({
  skill,
  artifactId,
  appOrigin,
}: {
  skill: Extract<VersionSkillLabel, { kind: 'official' }>
  artifactId: string | undefined
  appOrigin: string | undefined
}) {
  const { t } = useT()
  const starter = skillStarter(skill.starter)
  const showcaseUrl = SKILL_SHOWCASE_URLS[starter.id]
  return (
    <>
      <p className="m-0 px-2 text-sm">
        {t('vw.skillOfficialFollowed', { name: t(starter.title) })}
      </p>
      {isShowcaseOf(showcaseUrl, artifactId) ? null : (
        <Button asChild variant="ghost" className={skillRowClass}>
          <a href={showcaseUrl} target="_blank" rel="noopener">
            <span>
              {t('vw.skillOfficialSample')}
              <span className="sr-only">
                {t('vw.skillOfficialSampleNewTab')}
              </span>
            </span>
            <ArrowSquareOutIcon size={16} aria-hidden="true" />
          </a>
        </Button>
      )}
      <Button asChild variant="ghost" className={skillRowClass}>
        <a
          href={
            appOrigin ? new URL(SKILL_USE_PATH, appOrigin).href : SKILL_USE_PATH
          }
        >
          {t('vw.skillOfficialUse')}
          <CaretRightIcon size={16} aria-hidden="true" />
        </a>
      </Button>
    </>
  )
}

function SignedOutUpdateNotice({
  shown,
  hasNewerVersion,
  onShowLatest,
}: Pick<VersionWidgetProps, 'hasNewerVersion' | 'onShowLatest'> & {
  shown: boolean
}) {
  const { t } = useT()
  if (!shown) return null
  return (
    <>
      <div className="sr-only" role="status">
        {hasNewerVersion ? t('history.updateAvailable') : null}
      </div>
      {hasNewerVersion ? (
        <div className="max-phone:hidden">
          <VersionUpdateNotice onShowLatest={onShowLatest} announceSeparately />
        </div>
      ) : null}
    </>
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
    <div className="bg-background min-h-version-row border-border pointer-events-auto flex items-center justify-between gap-2 rounded-[var(--r-md)] border px-2 py-1.5 text-xs">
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
  spot,
  showVersionClue,
  showCommentClue,
  revisitContext,
  onVersion,
  onComments,
  onDismiss,
}: {
  spot: FabSpot | null
  showVersionClue: boolean
  showCommentClue: boolean
  revisitContext: VersionWidgetProps['revisitContext']
  onVersion: () => void
  onComments: () => void
  onDismiss: () => void
}) {
  const { t, tPlural, locale } = useT()
  if (!showVersionClue && !showCommentClue) return null
  return (
    <div
      className={cn(
        'pointer-events-none flex max-w-full flex-wrap gap-1.5',
        spot?.side === 'left' ? 'justify-start' : 'justify-end',
      )}
    >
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
      <IconButton
        type="button"
        icon={XIcon}
        size="md"
        className="bg-background pointer-events-auto"
        aria-label={t('vw.dismissNotice')}
        onClick={onDismiss}
      />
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
