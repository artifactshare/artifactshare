import { memo, useEffect, useRef } from 'react'
import { Link, useLocation, useViewTransitionState } from 'react-router'
import {
  EyeIcon,
  ChatTextIcon,
  PushPinIcon,
  StackIcon,
} from '@phosphor-icons/react'
import { IconButton } from '~/components/app/icon-button'
import { useFileLabels } from '../+hooks/use-file-labels'
import { AuthorAvatar } from '~/components/app/author-avatar'
import { BotBadge } from '~/components/app/user-kind-badge'
import { ExtTag } from '~/components/app/ext-tag'
import { CopyUrlButton, copyShareableUrl } from './copy-url-button'
import type { FileRowData } from '~/lib/file-row-data'
import { FileTypeIcon } from '~/components/app/file-type-icon'
import { VisibilityChip } from '~/components/app/visibility-chip'
import { displayTitle } from '~/lib/display-title'
import { currentGalleryReturnTo } from '~/lib/viewer-return'
import { versionBadgeLabel } from '~/lib/version-badge'
import { useT } from '~/hooks/use-t'
import { cn } from '~/lib/utils'
import { FileRowMenu } from './file-row-menu'
import { useSharingRecoverySignal } from '~/hooks/use-sharing-recovery-signal'
import {
  fileTableColumns,
  fileTableColumnsActions,
  filesTableColumns,
  filesTableColumnsActions,
  groupedFileTableColumns,
  groupedFileTableColumnsActions,
  groupedFilesTableColumns,
  groupedFilesTableColumnsActions,
  projectFileColumns,
  homeCompactFilesColumns,
  homeCompactLostAccessColumns,
  dateRailFilesColumns,
} from './file-list-styles'
import { TODAY, YESTERDAY, type RecentDatePresentation } from '~/lib/datetime'
import { fileHasUnread, unreadNewCommentLabel } from './unread-motion'
import { Checkbox } from '~/components/ui/checkbox'

const rowClassName = cn(
  'group border-divider relative box-border grid min-h-15.5 items-center gap-4 border-b px-3 text-sm',
  'hover:bg-accent last:border-b-0',
  'content-narrow:min-h-16 left-nav:content-narrow:py-2',
)

const mobileColsClassName = 'content-narrow:grid-cols-[minmax(0,1fr)_40px]'
const mobileColsActionsClassName =
  'content-narrow:grid-cols-[minmax(0,1fr)_76px]'

const rowLinkClassName =
  'absolute inset-y-0 left-0 right-12 z-1 rounded-[var(--r-sm)] text-inherit no-underline content-narrow:right-13'

const rowLinkActionsClassName =
  'absolute inset-y-0 left-0 right-22 z-1 rounded-[var(--r-sm)] text-inherit no-underline'

const homeCompactRowLinkClassName =
  'max-stack:!right-10 @max-[theme(--breakpoint-stack)]:right-13 @min-[theme(--breakpoint-stack)]:right-22'

const dateRailRowLinkClassName =
  '@max-recent-rail-collapse:right-[var(--spacing-recent-row-link-narrow-padded)] max-stack:!right-10 @min-recent-rail-collapse:@max-recent-rail-wide:!right-[var(--spacing-recent-row-link-narrow-padded)] @min-recent-rail-wide:!right-[var(--spacing-recent-row-link-wide)]'

const rowCopyClassName =
  'relative z-2 justify-self-end group-hover:opacity-100 focus-visible:opacity-100 [@media(hover:hover)]:opacity-0'

const fileCellClassName =
  'relative z-0 inline-flex min-w-0 items-center gap-3 pointer-events-none'

const titleCellClassName = 'flex min-w-0 flex-col gap-1 overflow-hidden'

const nameClassName = 'font-medium text-foreground'

const projectClassName =
  'inline-flex min-w-0 items-center gap-1 text-xs text-muted-foreground'

const commentPreviewClassName =
  'mt-0.5 flex min-w-0 items-start gap-1.5 text-xs text-muted-foreground content-narrow:flex-col content-narrow:gap-0.5'

const mobileMetaClassName =
  'hidden content-narrow:grid content-narrow:min-w-0 content-narrow:grid-cols-[auto_minmax(0,1fr)] content-narrow:items-center content-narrow:gap-x-2 content-narrow:gap-y-1 content-narrow:text-xs content-narrow:text-muted-foreground'

const mobileOwnerClassName =
  'inline-flex min-w-0 grow basis-23 items-center gap-1 truncate'

const desktopCellClassName =
  'relative z-0 truncate text-muted-foreground pointer-events-none content-narrow:hidden'

const authorClassName =
  'relative z-0 inline-flex min-w-0 items-center gap-1.5 overflow-hidden text-muted-foreground pointer-events-none content-narrow:hidden'

interface FileRowDisplay {
  showOwner?: boolean
  hideMobileOwner?: boolean
  inlineOwner?: boolean
  hideMobileVisibility?: boolean
  variant?: 'default' | 'project'
  versionDisplay?: 'with-unread' | 'recent'
  menuEnabled?: boolean
}

const FILE_ROW_SURFACES = {
  project: { variant: 'project', menuEnabled: true },
  files: {
    showOwner: false,
    hideMobileOwner: true,
    hideMobileVisibility: true,
    versionDisplay: 'recent',
    menuEnabled: true,
  },
  recent: { inlineOwner: true, hideMobileVisibility: true, menuEnabled: true },
} as const satisfies Record<string, FileRowDisplay>

interface FileRowProps {
  data: FileRowData
  surface?: keyof typeof FILE_ROW_SURFACES
  display?: FileRowDisplay
  versionBadge?: string | null
  menu?: React.ReactNode
  onAction?: (action: 'rename' | 'move' | 'visibility' | 'remove') => void
  pin?: { pinned: boolean; onToggle?: () => void }
  selection?: { selected: boolean; onToggle: () => void }
  richStats?: boolean
  unreadBadges?: boolean
  recencyPresentation?: 'row' | 'grouped' | 'grouped-with-preview'
  now?: string
  homeCompact?: boolean
  singleLineTitle?: boolean
  dateRail?: RecentDatePresentation
}

type FileRowViewProps = FileRowDisplay &
  Omit<FileRowProps, 'surface' | 'display' | 'pin' | 'selection'> & {
    onPinToggle?: () => void
    pinned?: boolean
    selectable?: boolean
    selected?: boolean
    onToggleSelect?: () => void
  }

export function FileRow({
  surface,
  display,
  pin,
  selection,
  ...props
}: FileRowProps) {
  return (
    <FileRowView
      {...(surface ? FILE_ROW_SURFACES[surface] : {})}
      {...display}
      pinned={pin?.pinned}
      onPinToggle={pin?.onToggle}
      selectable={selection !== undefined}
      selected={selection?.selected}
      onToggleSelect={selection?.onToggle}
      {...props}
    />
  )
}

function FileRowView({
  data,
  showOwner = true,
  hideMobileOwner = false,
  inlineOwner = false,
  hideMobileVisibility = false,
  variant = 'default',
  versionBadge = null,
  menu = null,
  menuEnabled = false,
  onAction,
  onPinToggle,
  pinned = false,
  richStats = false,
  selectable = false,
  selected = false,
  onToggleSelect,
  unreadBadges = false,
  versionDisplay = 'with-unread',
  recencyPresentation = 'row',
  now,
  homeCompact = false,
  singleLineTitle = false,
  dateRail,
}: FileRowViewProps) {
  const translator = useT()
  const { t } = translator
  const to = `/a/${data.id}`
  const linkRef = useRef<HTMLAnchorElement | null>(null)
  const wasTransitioningRef = useRef(false)
  const location = useLocation()
  const isTransitioning = useViewTransitionState(to)
  const sharingRecoverySignal = useSharingRecoverySignal(
    data.isOwner && onAction ? data.id : null,
  )
  const onOpenSharing =
    data.isOwner && onAction ? () => onAction('visibility') : undefined
  const title = displayTitle({
    name: data.fileName,
    derivedTitle: data.derivedTitle,
    titleOverride: data.titleOverride,
  })
  const rowLinkLabel = data.isUnopened
    ? `${title} · ${t('row.unopened')}`
    : unreadBadges && fileHasUnread(data)
      ? `${title} · ${t('row.unread')}`
      : title
  const layout = fileRowLayout({
    data,
    dateRail,
    homeCompact,
    showOwner,
    recencyPresentation,
    menuEnabled,
    variant,
    selected,
  })

  useEffect(() => {
    if (wasTransitioningRef.current && !isTransitioning) {
      linkRef.current?.focus()
    }
    wasTransitioningRef.current = isTransitioning
  }, [isTransitioning])

  return (
    <div
      data-slot="file-row"
      data-gap-audit-allow-touch
      className={layout.row}
      style={{
        viewTransitionName: isTransitioning
          ? `artifact-${data.id}-surface`
          : 'none',
      }}
    >
      {variant === 'project' ? (
        <ProjectFileRowSurface
          data={data}
          title={title}
          versionBadge={versionBadge}
        />
      ) : (
        <FileRowSurface
          data={data}
          title={title}
          showOwner={showOwner}
          hideMobileOwner={hideMobileOwner}
          inlineOwner={inlineOwner}
          hideMobileVisibility={hideMobileVisibility}
          richStats={richStats}
          unreadBadges={unreadBadges}
          versionDisplay={versionDisplay}
          recencyPresentation={recencyPresentation}
          now={now}
          homeCompact={homeCompact}
          singleLineTitle={singleLineTitle}
          dateRail={dateRail}
        />
      )}
      <Link
        ref={linkRef}
        to={to}
        state={{ galleryReturnTo: currentGalleryReturnTo(location) }}
        viewTransition
        className={layout.link}
        aria-label={rowLinkLabel}
      />
      {selectable && !data.lostAccess && data.isOwner ? (
        <label
          className={cn(
            'bg-accent content-narrow:hidden absolute top-1/2 left-3 z-2 flex -translate-y-1/2 items-center justify-center rounded-[var(--r-sm)] p-1',
            selected
              ? 'opacity-100'
              : 'opacity-0 group-hover:opacity-100 focus-within:opacity-100',
          )}
        >
          <Checkbox
            checked={selected}
            onCheckedChange={() => onToggleSelect?.()}
            className="cursor-pointer"
            aria-label={t('bulk.selectRow', { title })}
          />
        </label>
      ) : null}
      <FileRowActions
        data={data}
        variant={variant}
        menu={menu}
        menuEnabled={menuEnabled}
        onAction={onAction}
        onPinToggle={onPinToggle}
        pinned={pinned}
        homeCompact={homeCompact}
        dateRail={dateRail}
        onOpenSharing={onOpenSharing}
        sharingRecoverySignal={sharingRecoverySignal}
      />
    </div>
  )
}

interface FileRowSurfaceProps {
  data: FileRowData
  title: string
  showOwner: boolean
  hideMobileOwner: boolean
  inlineOwner: boolean
  hideMobileVisibility: boolean
  richStats: boolean
  versionDisplay: 'with-unread' | 'recent'
  unreadBadges: boolean
  recencyPresentation: 'row' | 'grouped' | 'grouped-with-preview'
  now?: string
  homeCompact: boolean
  singleLineTitle: boolean
  dateRail?: RecentDatePresentation
}

interface ProjectFileRowSurfaceProps {
  data: FileRowData
  title: string
  versionBadge: string | null
}

const ProjectFileRowSurface = memo(function ProjectFileRowSurface({
  data,
  title,
  versionBadge,
}: ProjectFileRowSurfaceProps) {
  const { owner } = useFileLabels(data)
  const { t, tPlural } = useT()
  return (
    <>
      <span className={fileCellClassName}>
        <FileTypeIcon kind={data.artifactKind} size="sm" />
        <span className={titleCellClassName}>
          <span className="inline-flex min-w-0 items-center gap-1.5">
            <span className={cn(nameClassName, 'truncate')} title={title}>
              {title}
            </span>
            {versionBadge ? (
              <span className="bg-warning-soft text-warning rounded-full px-1.5 py-0.5 text-xs whitespace-nowrap">
                {versionBadge}
              </span>
            ) : null}
          </span>
          <span className="text-muted-foreground inline-flex min-w-0 items-center gap-1.5 text-xs">
            <AuthorAvatar
              id={data.ownerId}
              image={data.ownerImage}
              initial={data.ownerInitial}
              size="xs"
            />
            <span className="min-w-0 truncate">{owner}</span>
            {data.ownerIsBot ? <BotBadge /> : null}
            {data.ownerIsExternal ? (
              <ExtTag label={t('author.external')} />
            ) : null}
          </span>
        </span>
      </span>
      <span className="text-muted-foreground pointer-events-none relative z-0 inline-flex items-center gap-3 text-xs">
        <span
          className="inline-flex items-center gap-1"
          aria-label={tPlural('card.viewCount', data.viewCount)}
        >
          <EyeIcon size={13} aria-hidden="true" />
          {data.viewCount}
        </span>
        {data.commentCount > 0 ? (
          <span
            className="max-phone:hidden inline-flex items-center gap-1"
            aria-label={tPlural('card.commentCount', data.commentCount)}
          >
            <ChatTextIcon size={13} aria-hidden="true" />
            {data.commentCount}
          </span>
        ) : null}
      </span>
    </>
  )
})

const FileRowSurface = memo(function FileRowSurface({
  data,
  title,
  showOwner,
  hideMobileOwner,
  inlineOwner,
  hideMobileVisibility,
  richStats,
  unreadBadges,
  versionDisplay,
  recencyPresentation,
  now,
  homeCompact,
  singleLineTitle,
  dateRail,
}: FileRowSurfaceProps) {
  const { owner, modified, activity, visibility } = useFileLabels(data)
  const { t, tPlural } = useT()

  const { motionSubline, motionSegments, projectSublineTitle, showUnreadDot } =
    fileMotionLabels({
      data,
      unreadBadges,
      versionDisplay,
      now,
      inlineOwner,
      owner,
      t,
      tPlural,
    })

  const compactOnly = compactFileColumnVisibility(
    Boolean(dateRail),
    homeCompact,
    data.lostAccess,
  )
  return (
    <>
      <span
        className={cn(
          dateRail &&
            '@max-recent-rail-collapse:col-span-1 @min-recent-rail-collapse:col-span-2 grid grid-cols-subgrid items-start',
          !dateRail && 'contents',
        )}
      >
        {dateRail ? <DateRailCell presentation={dateRail} /> : null}
        <span
          className={fileCellClassName}
          data-recent-main-cell={dateRail ? '' : undefined}
        >
          {dateRail?.fullDate ? (
            <span className="sr-only">
              {t('recent.viewedDate', { date: dateRail.fullDate })}
            </span>
          ) : null}
          {showUnreadDot ? (
            <span
              className="bg-link size-2 shrink-0 rounded-full"
              aria-hidden="true"
            />
          ) : null}
          <FileTypeIcon kind={data.artifactKind} size="sm" />
          <span className={titleCellClassName}>
            <span
              className={cn(
                nameClassName,
                singleLineTitle
                  ? 'truncate'
                  : homeCompact
                    ? 'line-clamp-2'
                    : 'truncate',
              )}
              title={title}
              data-recent-title-box={dateRail ? '' : undefined}
              data-recent-title-line={dateRail ? '' : undefined}
            >
              {title}
            </span>
            {data.isUnopened ? (
              <span className="text-muted-foreground text-xs">
                {t('row.unopened')}
              </span>
            ) : null}
            <FileProjectSubline
              data={data}
              owner={owner}
              inlineOwner={inlineOwner}
              motionSubline={motionSubline}
              projectSublineTitle={projectSublineTitle}
              motionSegments={motionSegments}
              dateRail={dateRail}
              homeCompact={homeCompact}
            />
            <FileCommentPreview
              data={data}
              recencyPresentation={recencyPresentation}
            />
            <FileMobileMetadata
              data={data}
              dateRail={dateRail}
              homeCompact={homeCompact}
              hideMobileVisibility={hideMobileVisibility}
              recencyPresentation={recencyPresentation}
              richStats={richStats}
              inlineOwner={inlineOwner}
              hideMobileOwner={hideMobileOwner}
              versionDisplay={versionDisplay}
              unreadBadges={unreadBadges}
              motionSegments={motionSegments}
              visibility={visibility}
              modified={modified}
              owner={owner}
            />
          </span>
        </span>
      </span>
      <FileDesktopMetadata
        data={data}
        visibility={visibility}
        recencyPresentation={recencyPresentation}
        modified={modified}
        activity={activity}
        richStats={richStats}
        showOwner={showOwner}
        homeCompact={homeCompact}
        inlineOwner={inlineOwner}
        owner={owner}
        compactOnly={compactOnly}
      />
    </>
  )
})

function FileOwner({
  data,
  owner,
  ownerNameClassName = 'truncate',
}: {
  data: FileRowData
  owner: string
  ownerNameClassName?: string
}) {
  const { t } = useT()
  return (
    <>
      <AuthorAvatar
        id={data.ownerId}
        image={data.ownerImage}
        initial={data.ownerInitial}
        size="xs"
      />
      <span className={ownerNameClassName}>{owner}</span>
      {data.ownerIsBot ? <BotBadge /> : null}
      {data.ownerIsExternal ? <ExtTag label={t('author.external')} /> : null}
    </>
  )
}

function DateRailCell({
  presentation,
}: {
  presentation: RecentDatePresentation
}) {
  return (
    <span
      aria-hidden="true"
      data-recent-date-cell
      data-gap-audit-allow-touch
      className="text-faint @max-recent-rail-collapse:hidden flex min-w-0 flex-col text-left text-xs whitespace-nowrap"
    >
      {presentation.label ? (
        <>
          <span
            data-recent-date-line
            className={cn(
              (presentation.label.primary === TODAY.en ||
                presentation.label.primary === TODAY.ja ||
                presentation.label.primary === YESTERDAY.en ||
                presentation.label.primary === YESTERDAY.ja) &&
                'text-foreground font-medium',
            )}
          >
            <span className="@min-recent-rail-wide:hidden">
              {presentation.compactLabel?.split('\n')[0] ??
                presentation.label.primary}
            </span>
            <span className="@min-recent-rail-wide:inline hidden">
              {presentation.label.primary}
            </span>
          </span>
          {presentation.label.secondary ? (
            <span className="@min-recent-rail-wide:inline hidden">
              {presentation.label.secondary}
            </span>
          ) : null}
          {presentation.compactLabel?.includes('\n') ? (
            <span className="@min-recent-rail-wide:hidden">
              {presentation.compactLabel.split('\n')[1]}
            </span>
          ) : null}
        </>
      ) : null}
    </span>
  )
}

function fileRowLayout({
  data,
  dateRail,
  homeCompact,
  showOwner,
  recencyPresentation,
  menuEnabled,
  variant,
  selected,
}: Pick<
  FileRowViewProps,
  | 'data'
  | 'dateRail'
  | 'homeCompact'
  | 'showOwner'
  | 'recencyPresentation'
  | 'menuEnabled'
  | 'variant'
  | 'selected'
>) {
  const groupedRecency = recencyPresentation !== 'row'
  const columnsClassName = dateRail
    ? dateRailFilesColumns
    : homeCompact
      ? data.lostAccess
        ? homeCompactLostAccessColumns
        : homeCompactFilesColumns
      : showOwner
        ? groupedRecency
          ? menuEnabled
            ? groupedFileTableColumnsActions
            : groupedFileTableColumns
          : menuEnabled
            ? fileTableColumnsActions
            : fileTableColumns
        : groupedRecency
          ? menuEnabled
            ? groupedFilesTableColumnsActions
            : groupedFilesTableColumns
          : menuEnabled
            ? filesTableColumnsActions
            : filesTableColumns

  return {
    row: cn(
      variant === 'project'
        ? cn(rowClassName, projectFileColumns)
        : cn(
            columnsClassName,
            rowClassName,
            homeCompact
              ? ''
              : menuEnabled
                ? mobileColsActionsClassName
                : mobileColsClassName,
          ),
      selected && 'bg-link-soft/50 hover:bg-link-soft/50',
      homeCompact && 'max-stack:px-0',
    ),
    link: cn(
      menuEnabled || variant === 'project'
        ? rowLinkActionsClassName
        : rowLinkClassName,
      homeCompact && !data.lostAccess && homeCompactRowLinkClassName,
      homeCompact && data.lostAccess && '!right-0',
      dateRail && dateRailRowLinkClassName,
    ),
  }
}

function FileRowActions({
  data,
  variant,
  menu,
  menuEnabled,
  onAction,
  onPinToggle,
  pinned,
  homeCompact,
  dateRail,
  onOpenSharing,
  sharingRecoverySignal,
}: Pick<
  FileRowViewProps,
  | 'data'
  | 'variant'
  | 'menu'
  | 'menuEnabled'
  | 'onAction'
  | 'onPinToggle'
  | 'pinned'
  | 'homeCompact'
  | 'dateRail'
> & {
  onOpenSharing?: () => void
  sharingRecoverySignal: ReturnType<typeof useSharingRecoverySignal>
}) {
  const translator = useT()
  const { t } = translator
  if (data.lostAccess) return null
  const defaultMenu = menuEnabled ? (
    <FileRowMenu
      onCopyUrl={() =>
        void copyShareableUrl(data.id, data.visibility, translator, {
          onOpenSharing,
          sharingActionSignal: sharingRecoverySignal,
        })
      }
      onAction={data.isOwner ? onAction : undefined}
      onPinToggle={variant === 'project' ? onPinToggle : undefined}
      pinned={pinned}
    />
  ) : null
  return (
    <span className="relative z-2 inline-flex items-center gap-1 justify-self-end">
      {variant === 'project' && onPinToggle ? (
        <IconButton
          type="button"
          icon={PushPinIcon}
          active={pinned}
          size="sm"
          className={cn(rowCopyClassName, 'content-narrow:hidden')}
          aria-label={t(pinned ? 'project.unpin' : 'project.pin')}
          onClick={onPinToggle}
        />
      ) : null}
      <CopyUrlButton
        shareableId={data.id}
        visibility={data.visibility}
        onOpenSharing={onOpenSharing}
        sharingActionSignal={sharingRecoverySignal}
        className={cn(
          rowCopyClassName,
          menuEnabled && 'content-narrow:hidden',
          homeCompact &&
            '@max-[theme(--breakpoint-stack)]:hidden @min-[theme(--breakpoint-stack)]:inline-flex',
          dateRail &&
            '@max-recent-rail-wide:hidden @min-recent-rail-wide:inline-flex',
        )}
      />
      {menu ?? defaultMenu}
    </span>
  )
}

function FileProjectSubline({
  data,
  owner,
  inlineOwner,
  motionSubline,
  projectSublineTitle,
  motionSegments,
  dateRail,
  homeCompact,
}: Pick<
  FileRowSurfaceProps,
  'data' | 'inlineOwner' | 'dateRail' | 'homeCompact'
> & {
  owner: string
  motionSubline: string | null
  projectSublineTitle: string
  motionSegments: string[]
}) {
  if (!data.projectName && !motionSubline && !inlineOwner) return null
  return (
    <span className={projectClassName} title={projectSublineTitle}>
      {inlineOwner ? (
        <>
          <FileOwner data={data} owner={owner} />
        </>
      ) : null}
      {motionSubline ? (
        <span
          className={cn(
            'min-w-0 truncate',
            motionSublineVisibility(
              inlineOwner,
              Boolean(dateRail),
              homeCompact,
            ),
          )}
        >
          {inlineOwner ? <span aria-hidden="true"> · </span> : null}
          {motionSegments.join(' · ')}
        </span>
      ) : null}
      {data.projectName ? (
        <>
          {inlineOwner || motionSubline ? (
            <span
              className={cn(
                !inlineOwner && motionSubline && 'content-narrow:hidden',
              )}
              aria-hidden="true"
            >
              {' '}
              ·{' '}
            </span>
          ) : null}
          <StackIcon
            size={13}
            className="text-link flex-none"
            aria-hidden="true"
          />
          <span className="truncate">{data.projectName}</span>
          {data.contextualWorkspaceLabel ? (
            <>
              <span aria-hidden="true"> · </span>
              <span className="text-faint min-w-0 truncate">
                {data.contextualWorkspaceLabel}
              </span>
            </>
          ) : null}
        </>
      ) : null}
    </span>
  )
}

function FileCommentPreview({
  data,
  recencyPresentation,
}: Pick<FileRowSurfaceProps, 'data' | 'recencyPresentation'>) {
  const { t } = useT()
  return recencyPresentation === 'grouped-with-preview' &&
    data.latestUnreadComment?.body ? (
    <span className={commentPreviewClassName}>
      <span className="text-link inline-flex shrink-0 items-center gap-1">
        <ChatTextIcon size={13} aria-hidden="true" />
        <span>{t('row.newComment')}</span>
      </span>
      <span className="grid min-w-0 gap-0.5">
        <span className="line-clamp-2 min-w-0 [overflow-wrap:anywhere] break-words">
          {data.latestUnreadComment.authorName ? (
            <span className="content-narrow:max-w-1/3 inline-block truncate align-bottom">
              {data.latestUnreadComment.authorName}
            </span>
          ) : null}
          {data.latestUnreadComment.authorName ? ': ' : null}
          {data.latestUnreadComment.body}
        </span>
        {(data.unreadCommentRemainingCount ?? 0) > 0 ? (
          <span className="text-link whitespace-nowrap">
            {t('row.moreComments', {
              count: data.unreadCommentRemainingCount ?? 0,
            })}
          </span>
        ) : null}
      </span>
    </span>
  ) : null
}

function FileMobileMetadata({
  data,
  dateRail,
  homeCompact,
  hideMobileVisibility,
  recencyPresentation,
  richStats,
  inlineOwner,
  hideMobileOwner,
  versionDisplay,
  unreadBadges,
  motionSegments,
  visibility,
  modified,
  owner,
}: Omit<FileRowSurfaceProps, 'title' | 'showOwner' | 'singleLineTitle'> & {
  motionSegments: string[]
  visibility: string
  modified: string | null
  owner: string
}) {
  const { tPlural } = useT()
  return (
    <span
      className={cn(
        mobileMetaClassName,
        dateRail
          ? '@max-recent-rail-wide:grid @min-recent-rail-wide:hidden'
          : homeCompact &&
              '@max-[theme(--breakpoint-stack)]:grid @min-[theme(--breakpoint-stack)]:hidden',
      )}
      data-regression-responsive="mobile-only"
    >
      {dateRail?.compactLabel ? (
        <span
          aria-hidden="true"
          className="@min-recent-rail-collapse:hidden col-span-2 min-w-0 text-xs whitespace-pre-line"
        >
          {dateRail.compactLabel}
        </span>
      ) : null}
      <VisibilityChip
        visibility={data.visibility}
        label={visibility}
        className={hideMobileVisibility ? 'content-narrow:hidden' : undefined}
      />
      {recencyPresentation === 'row' ? (
        <span className="min-w-0 flex-none truncate">{modified ?? '—'}</span>
      ) : null}
      {richStats ? (
        <span
          className="inline-flex flex-none items-center gap-1"
          aria-label={tPlural('card.viewCount', data.viewCount)}
        >
          <EyeIcon size={13} aria-hidden="true" />
          {data.viewCount}
        </span>
      ) : null}
      {!inlineOwner && !hideMobileOwner ? (
        <span className={cn(mobileOwnerClassName, 'col-span-2')}>
          <FileOwner
            data={data}
            owner={owner}
            ownerNameClassName="min-w-0 truncate"
          />
        </span>
      ) : null}
      {(versionDisplay === 'recent' ||
        ((inlineOwner || !hideMobileOwner) && unreadBadges)) &&
      motionSegments.length > 0 ? (
        <span className="col-span-2 min-w-0 truncate">
          {motionSegments.join(' · ')}
        </span>
      ) : null}
    </span>
  )
}

function fileMotionLabels({
  data,
  unreadBadges,
  versionDisplay,
  now,
  inlineOwner,
  owner,
  t,
  tPlural,
}: Pick<
  FileRowSurfaceProps,
  'data' | 'unreadBadges' | 'versionDisplay' | 'now' | 'inlineOwner'
> & {
  owner: string
  t: ReturnType<typeof useT>['t']
  tPlural: ReturnType<typeof useT>['tPlural']
}) {
  const versionMotionLabel =
    (unreadBadges || versionDisplay === 'recent') && now
      ? versionBadgeLabel(data, now, (version) =>
          t('project.versionBadge', { version }),
        )
      : null
  const unreadCommentLabel = unreadBadges
    ? unreadNewCommentLabel(data.unreadCommentCount ?? 0, t, tPlural)
    : null
  const motionSubline = versionMotionLabel || unreadCommentLabel
  const showUnreadDot = unreadBadges && fileHasUnread(data)

  const motionSegments = [versionMotionLabel, unreadCommentLabel].filter(
    (segment): segment is string => Boolean(segment),
  )
  const projectSublineTitle = [
    inlineOwner ? owner : null,
    ...motionSegments,
    data.projectName,
    data.contextualWorkspaceLabel,
  ]
    .filter((segment): segment is string => Boolean(segment))
    .join(' · ')

  return { motionSubline, motionSegments, projectSublineTitle, showUnreadDot }
}

function FileDesktopMetadata({
  data,
  visibility,
  recencyPresentation,
  modified,
  activity,
  richStats,
  showOwner,
  homeCompact,
  inlineOwner,
  owner,
  compactOnly,
}: Pick<
  FileRowSurfaceProps,
  | 'data'
  | 'recencyPresentation'
  | 'richStats'
  | 'showOwner'
  | 'homeCompact'
  | 'inlineOwner'
> & {
  visibility: string
  modified: string | null
  activity: string
  owner: string
  compactOnly: string
}) {
  const { tPlural } = useT()
  return (
    <>
      <VisibilityChip
        visibility={data.visibility}
        label={visibility}
        className={cn(
          'content-narrow:hidden pointer-events-none relative z-0 justify-self-start',
          compactOnly,
        )}
        data-regression-responsive="desktop-only"
      />
      {recencyPresentation === 'row' ? (
        <span
          className={cn(desktopCellClassName, 'text-left', compactOnly)}
          data-regression-responsive="desktop-only"
        >
          {modified ?? '—'}
        </span>
      ) : null}
      <span
        className={cn(desktopCellClassName, compactOnly)}
        data-regression-responsive="desktop-only"
      >
        {richStats ? (
          <span className="inline-flex items-center gap-3">
            <span
              className="inline-flex items-center gap-1"
              aria-label={tPlural('card.viewCount', data.viewCount)}
            >
              <EyeIcon size={13} aria-hidden="true" />
              {data.viewCount}
            </span>
            {data.commentCount > 0 ? (
              <span
                className="inline-flex items-center gap-1"
                aria-label={tPlural('card.commentCount', data.commentCount)}
              >
                <ChatTextIcon size={13} aria-hidden="true" />
                {data.commentCount}
              </span>
            ) : null}
          </span>
        ) : (
          activity
        )}
      </span>
      {showOwner && !(homeCompact && inlineOwner) ? (
        <span
          className={cn(authorClassName, compactOnly)}
          data-regression-responsive="desktop-only"
        >
          <FileOwner
            data={data}
            owner={owner}
            ownerNameClassName="min-w-0 truncate"
          />
        </span>
      ) : null}
    </>
  )
}

function motionSublineVisibility(
  inlineOwner: boolean,
  dateRail: boolean,
  homeCompact: boolean,
) {
  if (inlineOwner && dateRail) return '@max-recent-rail-wide:hidden'
  if (inlineOwner && homeCompact)
    return '@max-[theme(--breakpoint-stack)]:hidden'
  return 'content-narrow:hidden'
}

function compactFileColumnVisibility(
  dateRail: boolean,
  homeCompact: boolean,
  lostAccess: boolean | undefined,
) {
  return dateRail
    ? '@max-recent-rail-wide:hidden'
    : homeCompact
      ? lostAccess
        ? 'hidden'
        : '@max-[theme(--breakpoint-stack)]:hidden'
      : ''
}
