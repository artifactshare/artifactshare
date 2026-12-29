import { EyeIcon, EyeSlashIcon, WarningIcon } from '@phosphor-icons/react'
import { useState } from 'react'
import { ExtTag } from '~/components/app/ext-tag'
import { Button } from '@artifactshare/ui/button'
import { useT } from '~/hooks/use-t'
import type {
  AudienceChange,
  MoveAudienceChanges,
  MoveAudiencePreview,
} from '~/lib/move-audience-delta'
import { dialogNoteWarnClassName } from './dialog-note-styles'
import {
  isMoveAudiencePreview,
  type MoveAudience,
} from './move-shareable-dialog-state'

const PEOPLE_SHOWN = 5

export function MoveAudienceSummary({
  destination,
  audience,
  shareWithProject,
  fileCount,
  onRetry,
}: {
  destination: string | null
  audience: MoveAudience | undefined
  shareWithProject: boolean
  fileCount: number
  onRetry: () => void
}) {
  const { t } = useT()
  const announcement = useMoveAudienceAnnouncement(audience, shareWithProject)
  return (
    <div className={audience ? undefined : 'sr-only'}>
      <p role="status" className="sr-only">
        {announcement}
      </p>
      {audience === 'checking' ? (
        <p className="text-muted-foreground" aria-hidden="true">
          {t('move.audienceChecking')}
        </p>
      ) : null}
      {audience === 'failed' || audience === 'retrying' ? (
        <div className="flex items-center justify-between gap-2">
          <p className="text-destructive">{t('move.audienceFailed')}</p>
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            pending={audience === 'retrying'}
            pendingLabel={t('move.retrying')}
            onClick={onRetry}
          >
            {t('move.retry')}
          </Button>
        </div>
      ) : null}
      {isMoveAudiencePreview(audience) ? (
        <CheckedAudience
          key={destination}
          audience={audience}
          shareWithProject={shareWithProject}
          fileCount={fileCount}
        />
      ) : null}
    </div>
  )
}

function useMoveAudienceAnnouncement(
  audience: MoveAudience | undefined,
  shareWithProject: boolean,
) {
  const { t, tPlural } = useT()
  if (!audience) return ''
  if (audience === 'failed') return t('move.audienceFailed')
  if (!isMoveAudiencePreview(audience)) return t('move.audienceChecking')
  const changes = (shareWithProject && audience.share) || audience.keep
  if (changes.changedFiles === 0) return t('move.audienceSame')
  return [
    ...(
      [
        ['move.audienceGained', changes.gained],
        ['move.audienceLost', changes.lost],
      ] as const
    ).flatMap(([label, { count }]) =>
      count > 0
        ? [`${t(label)}: ${tPlural('move.audiencePeople', count)}`]
        : [],
    ),
    ...changeWarnings(changes, { t, tPlural }),
  ].join(' ')
}

function changeWarnings(
  { gained, lost, opensToLaterMembers }: MoveAudienceChanges,
  { t, tPlural }: Pick<ReturnType<typeof useT>, 't' | 'tPlural'>,
) {
  return [
    gained.externalCount > 0
      ? tPlural('move.audienceExternalWarn', gained.externalCount)
      : null,
    opensToLaterMembers ? t('move.audienceLaterMembers') : null,
    lost.people.some((person) => person.isYou)
      ? t('move.audienceYouLose')
      : null,
  ].filter((warning) => warning !== null)
}

function CheckedAudience({
  audience,
  shareWithProject,
  fileCount,
}: {
  audience: MoveAudiencePreview
  shareWithProject: boolean
  fileCount: number
}) {
  const { t, tPlural } = useT()
  const changes = (shareWithProject && audience.share) || audience.keep
  return (
    <div className="flex flex-col gap-2">
      {audience.alreadyThere > 0 ? (
        <p className="text-muted-foreground">
          {tPlural('move.alreadyThere', audience.alreadyThere)}
        </p>
      ) : null}
      {changes.changedFiles === 0 ? (
        <p>{t('move.audienceSame')}</p>
      ) : (
        <AudienceChanges changes={changes} fileCount={fileCount} />
      )}
      {audience.keptPrivate ? (
        <p className="text-muted-foreground">
          {fileCount > 1
            ? t('bulk.audienceKept')
            : t(
                audience.keptPrivate === 'workspace-project'
                  ? 'move.audienceKeptWorkspaceProject'
                  : 'move.audienceKeptExternalMembers',
              )}
        </p>
      ) : null}
    </div>
  )
}

function AudienceChanges({
  changes,
  fileCount,
}: {
  changes: MoveAudienceChanges
  fileCount: number
}) {
  const { t, tPlural } = useT()
  const { changedFiles, gained, lost } = changes
  const warnings = changeWarnings(changes, { t, tPlural })
  return (
    <>
      {fileCount > 1 ? (
        <p>
          {t('move.audienceSomeFiles', { n: changedFiles, total: fileCount })}
        </p>
      ) : null}
      {warnings.length > 0 ? (
        <div className={`${dialogNoteWarnClassName} flex gap-2`}>
          <WarningIcon className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
          <div>
            {warnings.map((warning) => (
              <p key={warning}>{warning}</p>
            ))}
          </div>
        </div>
      ) : null}
      {gained.count + lost.count > 0 ? (
        <dl className="divide-divider border-divider divide-y rounded-[var(--r-md)] border">
          <AudienceGroup
            icon={<EyeIcon aria-hidden="true" />}
            label={t('move.audienceGained')}
            change={gained}
            workspaceLabel={t('move.audienceGainedWorkspace', {
              n: gained.workspaceCount,
            })}
          />
          <AudienceGroup
            icon={<EyeSlashIcon aria-hidden="true" />}
            label={t('move.audienceLost')}
            change={lost}
            workspaceLabel={tPlural(
              'move.audienceLostWorkspace',
              lost.workspaceCount,
            )}
          />
        </dl>
      ) : null}
    </>
  )
}

function AudienceGroup({
  icon,
  label,
  change,
  workspaceLabel,
}: {
  icon: React.ReactNode
  label: string
  change: AudienceChange
  workspaceLabel: string
}) {
  const { t, tPlural } = useT()
  const [showAll, setShowAll] = useState(false)
  if (change.count === 0) return null
  const names = change.people.map(({ name }) => name)
  const shown = showAll ? change.people : change.people.slice(0, PEOPLE_SHOWN)
  const hidden = change.people.length - shown.length
  const hiddenNames =
    change.count - change.workspaceCount - change.people.length
  return (
    <div className="flex flex-col gap-1 p-2">
      <dt className="flex items-center gap-1.5 font-medium [&>svg]:size-4">
        {icon}
        {label}
        <span className="text-muted-foreground ml-auto font-normal">
          {tPlural('move.audiencePeople', change.count)}
        </span>
      </dt>
      <dd className="pl-5.5">
        <ul className="flex flex-wrap gap-x-3 gap-y-1">
          {change.workspaceCount > 0 ? <li>{workspaceLabel}</li> : null}
          {shown.map((person) => (
            <li
              key={person.email}
              className="flex max-w-full min-w-0 flex-wrap items-center gap-x-1"
            >
              <span className="max-w-full truncate">
                {person.isYou
                  ? t('move.audienceYou')
                  : (person.name ?? person.email)}
              </span>
              {person.name &&
              !person.isYou &&
              (person.external ||
                names.indexOf(person.name) !==
                  names.lastIndexOf(person.name)) ? (
                <span className="text-muted-foreground max-w-full truncate text-xs">
                  {person.email}
                </span>
              ) : null}
              {person.external ? (
                <ExtTag label={t('move.audienceExternal')} />
              ) : null}
            </li>
          ))}
          {hiddenNames > 0 ? (
            <li>{tPlural('move.audienceHiddenNames', hiddenNames)}</li>
          ) : null}
          {change.people.length > PEOPLE_SHOWN ? (
            <li>
              <Button
                type="button"
                variant="link"
                size="xs"
                className="h-auto p-0 text-sm"
                aria-expanded={showAll}
                onClick={() => setShowAll(!showAll)}
              >
                {showAll
                  ? t('move.audienceLess')
                  : t('move.audienceMore', { n: hidden })}
              </Button>
            </li>
          ) : null}
        </ul>
      </dd>
    </div>
  )
}
