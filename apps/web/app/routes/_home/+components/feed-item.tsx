import { feedLocation } from './feed-location'
import { feedEventText } from './feed-event-text'
import { Link } from 'react-router'
import { ArtifactLink } from '~/components/app/artifact-link'
import {
  EyeIcon,
  ChatTextIcon,
  GitBranchIcon,
  PlusIcon,
  UsersIcon,
} from '@phosphor-icons/react'
import type { ReactNode } from 'react'
import type { FeedEventRow } from '~/services/events.server'
import { useRelativeTime } from '~/components/app/render-clock'
import { useT } from '~/hooks/use-t'

const eventIcons: Partial<Record<FeedEventRow['type'], typeof EyeIcon>> = {
  artifact_viewed: EyeIcon,
  comment_posted: ChatTextIcon,
  version_published: GitBranchIcon,
  project_shared: UsersIcon,
}
const eventIconClasses: Partial<Record<FeedEventRow['type'], string>> = {
  artifact_viewed: 'bg-link-soft text-link',
  comment_posted: 'text-link',
  version_published: 'bg-warning-soft text-warning',
  project_shared: 'bg-success-soft text-success',
}

function inline(value: string, name: string, child: ReactNode) {
  const parts = value.split(`{${name}}`)
  return parts.length === 2 ? (
    <>
      {parts[0]}
      {child}
      {parts[1]}
    </>
  ) : (
    value
  )
}

export function FeedItem({
  row,
  compact = false,
  showLocation = false,
}: {
  row: FeedEventRow
  compact?: boolean
  showLocation?: boolean
}) {
  const formatRelative = useRelativeTime()
  const { locale, t } = useT()
  const isAddDigest = (row.addCount ?? 0) >= 2
  const isDigest = typeof row.viewedFileCount === 'number'
  const text = feedEventText(row, t)
  const artifactLink = (
    <ArtifactLink
      className="text-foreground font-medium hover:underline"
      artifactId={row.shareableId}
    >
      {row.shareableTitle}
    </ArtifactLink>
  )
  const renderedText = isAddDigest
    ? inline(
        text,
        'project',
        <Link
          className="text-foreground font-medium hover:underline"
          to={`/projects/${row.containerId}/files`}
        >
          {row.containerName}
        </Link>,
      )
    : !isDigest && row.type !== 'comment_posted'
      ? inline(text, 'title', artifactLink)
      : row.type === 'comment_posted'
        ? inline(text, 'title', artifactLink)
        : text
  const location = feedLocation(row, showLocation, t)
  const Icon = eventIcons[row.type] ?? PlusIcon
  const iconClass =
    eventIconClasses[row.type] ?? 'bg-muted text-muted-foreground'
  return (
    <li className="border-divider flex gap-3 border-b px-1 py-3 text-sm">
      <span
        aria-hidden="true"
        className={`flex size-6 shrink-0 items-center justify-center rounded ${iconClass}`}
      >
        <Icon size={16} />
      </span>
      <div className="min-w-0 flex-1">
        <div className="wrap-anywhere">{renderedText}</div>
        {isDigest ? (
          <div className="text-muted-foreground max-stack:line-clamp-2 wrap-anywhere">
            {t('home.viewDigestTop')}{' '}
            {row.viewTopItems?.map((item, index) => (
              <span key={item.shareableId}>
                {index > 0 ? t('home.listSeparator') : null}
                <ArtifactLink
                  className="text-foreground font-medium hover:underline"
                  artifactId={item.shareableId}
                >
                  {item.title}
                </ArtifactLink>
                <span className="text-muted-foreground"> ({item.count})</span>
              </span>
            ))}
          </div>
        ) : null}
        {row.commentBody && !compact ? (
          <p className="text-muted-foreground line-clamp-2">
            {row.commentBody}
          </p>
        ) : null}
        <div className="text-muted-foreground flex items-center gap-1 text-xs">
          <time dateTime={row.createdAt}>
            {formatRelative(row.createdAt, locale)}
          </time>
          {location ? (
            <>
              <span aria-hidden="true">·</span>
              <span className="flex items-center gap-1">{location}</span>
            </>
          ) : null}
        </div>
      </div>
    </li>
  )
}
