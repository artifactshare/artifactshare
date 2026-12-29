import { ArrowSquareOutIcon, MicrophoneIcon } from '@phosphor-icons/react'
import { Link, redirect } from 'react-router'
import type { Route } from './+types/meetings'
import { ArtifactLink } from '~/components/app/artifact-link'
import { AppDividerList } from '~/components/app/app-divider-list'
import { AppEmptyState } from '~/components/app/app-empty-state'
import {
  AppPageHeader,
  AppPageHeaderActions,
  AppPageHeaderMain,
  AppPageHeaderTitle,
} from '~/components/app/app-page-header'
import { listMainClassName } from '~/components/app/page-shell-styles'
import { VisibilityChip } from '~/components/app/visibility-chip'
import { Button } from '@artifactshare/ui/button'
import { ArtifactRowSurface } from '~/components/app/page-transition'
import { useReturnFocus } from '~/hooks/use-return-focus'
import { useT } from '~/hooks/use-t'
import { useViewerCalendar } from '~/hooks/use-viewer-calendar'
import { formatClockTime, groupByDay } from '~/lib/datetime'
import { isFlagOn } from '~/lib/feature-flags.server'
import { pageTitleMeta } from '~/lib/page-title'
import { parsePageParam } from '~/lib/pagination'
import { shortVisibilityLabelKey } from '~/lib/visibility-labels'
import { requireUser } from '~/middleware/context'
import { fileDateHeadingClassName } from '~/routes/_home/+components/file-list-styles'
import { createDb } from '~/services/db.server'
import {
  listRecordedMeetings,
  type MeetingListItem,
} from '~/services/meeting/meetings.server'

const RECORDER_LINK = 'artifact-share://record'
const RECORDER_INSTALL_URL =
  'https://github.com/artifactshare/artifactshare/tree/main/apps/meeting-recorder#アプリを試す'

export async function loader({ url, context }: Route.LoaderArgs) {
  const user = requireUser(context)
  if (!(await isFlagOn('meetings', { workspaceId: user.workspaceId })))
    throw new Response('Not found', { status: 404 })
  const page = parsePageParam(url.searchParams)
  const list = await listRecordedMeetings(createDb(), user, page)
  if (page > 1 && list.meetings.length === 0) throw redirect('/meetings')
  return { page, ...list }
}

export const meta = pageTitleMeta('meetings.title')

export default function MeetingsPage({ loaderData }: Route.ComponentProps) {
  const { t } = useT()
  const { meetings, page, hasOlder } = loaderData
  return (
    <main className={listMainClassName}>
      <AppPageHeader>
        <AppPageHeaderMain>
          <AppPageHeaderTitle>{t('meetings.title')}</AppPageHeaderTitle>
          <p className="text-muted-foreground mt-1 max-w-(--spacing-guide-shell-prose-max) text-sm text-pretty">
            {t('meetings.lead')}
            <span className="any-pointer-fine:hidden">
              {' '}
              {t('meetings.needsComputer')}
            </span>
          </p>
        </AppPageHeaderMain>
        <AppPageHeaderActions className="hidden any-pointer-fine:flex">
          <Button size="sm" asChild>
            <a href={RECORDER_LINK}>
              <MicrophoneIcon weight="bold" aria-hidden="true" />
              {t('meetings.record')}
            </a>
          </Button>
        </AppPageHeaderActions>
      </AppPageHeader>
      {meetings.length === 0 ? (
        <AppEmptyState
          icon={<MicrophoneIcon />}
          title={t('meetings.empty.title')}
          body={t('meetings.empty.body')}
          action={<RecorderInstall />}
        />
      ) : (
        <MeetingDays meetings={meetings} />
      )}
      {page > 1 || hasOlder ? (
        <nav
          aria-label={t('meetings.pages')}
          className="mt-5 flex items-center justify-between"
        >
          {page > 1 ? (
            <Button variant="outline" size="sm" asChild>
              <Link
                to={page === 2 ? '/meetings' : `/meetings?page=${page - 1}`}
              >
                {t('meetings.newer')}
              </Link>
            </Button>
          ) : (
            <span />
          )}
          {hasOlder ? (
            <Button variant="outline" size="sm" asChild>
              <Link to={`/meetings?page=${page + 1}`}>
                {t('meetings.older')}
              </Link>
            </Button>
          ) : null}
        </nav>
      ) : null}
      {meetings.length > 0 ? (
        <div className="mt-6 px-3">
          <RecorderInstall />
        </div>
      ) : null}
    </main>
  )
}

function RecorderInstall() {
  const { t } = useT()
  return (
    <p className="text-muted-foreground m-0 hidden text-sm text-pretty any-pointer-fine:block">
      {t('meetings.installNote')}{' '}
      <a
        href={RECORDER_INSTALL_URL}
        target="_blank"
        rel="noopener"
        className="text-link inline-flex items-center gap-1 underline-offset-2 hover:underline"
      >
        {t('meetings.install')}
        <span className="sr-only">{t('vw.skillOfficialSampleNewTab')}</span>
        <ArrowSquareOutIcon size={14} aria-hidden="true" />
      </a>
    </p>
  )
}

function MeetingDays({ meetings }: { meetings: MeetingListItem[] }) {
  const { locale } = useT()
  const { hydrated, timeZone, now } = useViewerCalendar()
  const days = hydrated
    ? groupByDay(
        meetings,
        (meeting) => meeting.startedAt,
        locale,
        now,
        timeZone,
      )
    : [{ key: 'ssr', heading: '\u00a0', items: meetings }]
  return (
    <AppDividerList>
      {days.map((day) => (
        <section key={day.key}>
          <h2 className={fileDateHeadingClassName}>{day.heading}</h2>
          <ul className="m-0 list-none p-0">
            {day.items.map((meeting) => (
              <MeetingRow
                key={meeting.id}
                meeting={meeting}
                time={
                  hydrated
                    ? formatClockTime(meeting.startedAt, locale, timeZone)
                    : null
                }
              />
            ))}
          </ul>
        </section>
      ))}
    </AppDividerList>
  )
}

function MeetingRow({
  meeting,
  time,
}: {
  meeting: MeetingListItem
  time: string | null
}) {
  const { t, tPlural } = useT()
  const linkRef = useReturnFocus(meeting.id)
  const length = tPlural(
    'meetings.minutes',
    Math.max(1, Math.round(meeting.seconds / 60)),
  )
  return (
    <ArtifactRowSurface artifactId={meeting.id}>
      <li className="border-divider border-b last:border-b-0">
        <ArtifactLink
          ref={linkRef}
          artifactId={meeting.id}
          className="text-foreground hover:bg-accent focus-visible:ring-ring/50 flex min-h-15.5 items-center gap-4 rounded-[var(--r-sm)] px-3 py-2 text-sm no-underline outline-none focus-visible:ring-3"
        >
          <span className="min-w-0 flex-1">
            <span className="block font-medium [overflow-wrap:anywhere]">
              {meeting.title}
            </span>
            <span className="text-muted-foreground block text-xs tabular-nums">
              {time ? `${time} · ${length}` : length}
            </span>
          </span>
          <VisibilityChip
            visibility={meeting.visibility}
            label={t(
              shortVisibilityLabelKey(
                meeting.visibility,
                meeting.hasDirectGrants,
              ),
            )}
          />
        </ArtifactLink>
      </li>
    </ArtifactRowSurface>
  )
}
