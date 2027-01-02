import { TableEmptyRow } from '~/components/form/table-empty-row'
import { SettingsPage } from '~/components/form/settings-page'
import { SettingsSection } from '~/components/form/settings-section'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@artifactshare/ui/table'
import { Pager } from '~/components/form/pager'
import { BotBadge, UserKindBadge } from '~/components/app/user-kind-badge'
import { useT } from '~/hooks/use-t'
import { useRelativeTime } from '~/components/app/render-clock'
import {
  displayName,
  AUDIT_EVENTS_PAGE_SIZE,
  type AuditEventEntry,
  type AuditEventsPageResult,
} from '~/lib/team-management'
import type { AuditLogPage as AuditLogPageData } from '~/lib/audit-log'
import { AuditLogPage } from './audit-log-page'
import { auditActionText, auditSubjectText } from '../+lib/audit-event-text'
import { truncateCellClassName } from '~/components/form/settings-text-styles'

function activityPageLink(page: number): string {
  return `/settings/activity?page=${page}`
}

export default function ActivityPage({
  loaderData,
}: {
  loaderData: AuditEventsPageResult | AuditLogPageData
}) {
  return 'entries' in loaderData ? (
    <AuditLogPage data={loaderData} />
  ) : (
    <ActivityHistory loaderData={loaderData} />
  )
}

function ActivityHistory({
  loaderData,
}: {
  loaderData: AuditEventsPageResult
}) {
  const { t, locale } = useT()
  const { events, total, page } = loaderData
  return (
    <SettingsPage>
      <SettingsSection
        title={t('team.activity.title')}
        description={t('team.activity.body')}
      >
        <Table>
          <TableHeader className="content-narrow:hidden">
            <TableRow>
              <TableHead>{t('team.activity.actionHeader')}</TableHead>
              <TableHead>{t('team.activity.subject')}</TableHead>
              <TableHead>{t('team.activity.actor')}</TableHead>
              <TableHead>{t('team.activity.time')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {events.map((event) => (
              <ActivityRow key={event.id} event={event} locale={locale} />
            ))}
            {events.length === 0 ? (
              <TableEmptyRow colSpan={4}>
                {t('team.activity.empty')}
              </TableEmptyRow>
            ) : null}
          </TableBody>
        </Table>
        <Pager
          page={page}
          total={total}
          pageSize={AUDIT_EVENTS_PAGE_SIZE}
          hrefFor={(nextPage) =>
            nextPage > 1 ? activityPageLink(nextPage) : '/settings/activity'
          }
          labels={{
            range: 'team.activity.range',
            prev: 'team.activity.page.prev',
            next: 'team.activity.page.next',
          }}
        />
      </SettingsSection>
    </SettingsPage>
  )
}

function ActivityRow({
  event,
  locale,
}: {
  event: AuditEventEntry
  locale: 'ja' | 'en'
}) {
  const formatRelative = useRelativeTime()
  const { t } = useT()
  const action = auditActionText(event.action, t)
  const subject = auditSubjectText(event, t)
  const subjectIsBot =
    event.subject?.kind === 'bot' || event.action.startsWith('bot.')
  const notificationEvent =
    event.action.startsWith('access_request.email.') ||
    event.action.startsWith('access_request.slack.')
  const accessRequestEvent = event.action.startsWith('access_request.')
  const subjectNode = subject ? (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-[var(--spacing-1)] break-words">
      {subject}
      {subjectIsBot ? <BotBadge /> : null}
    </span>
  ) : (
    '—'
  )
  const actorNode = event.actor ? (
    <span className="inline-flex min-w-0 flex-wrap items-center gap-[var(--spacing-1)] break-words">
      {actorText(event)}
      <UserKindBadge kind={event.actor.kind} />
    </span>
  ) : notificationEvent ? (
    t('team.activity.system')
  ) : (
    '—'
  )
  const actorTitle = event.actor
    ? actorText(event)
    : notificationEvent
      ? t('team.activity.system')
      : '—'
  const values = [
    [t('team.activity.actionHeader'), action],
    [t('team.activity.subject'), subjectNode],
    [t('team.activity.actor'), actorNode],
    [t('team.activity.time'), formatRelative(event.createdAt, locale)],
  ] as const
  return (
    <TableRow>
      <TableCell className="content-narrow:hidden">{action}</TableCell>
      <TableCell className="content-narrow:hidden max-w-96 break-words whitespace-normal">
        {subjectNode}
      </TableCell>
      <TableCell className="content-narrow:hidden">
        <span
          className={
            accessRequestEvent
              ? 'block min-w-0 break-words whitespace-normal'
              : truncateCellClassName
          }
          title={actorTitle}
        >
          {actorNode}
        </span>
      </TableCell>
      <TableCell className="content-narrow:hidden">
        {formatRelative(event.createdAt, locale)}
      </TableCell>
      <TableCell
        className="content-narrow:table-cell content-narrow:whitespace-normal hidden"
        colSpan={4}
      >
        <dl className="grid gap-2">
          {values.map(([label, value]) => (
            <div
              key={label}
              className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1"
            >
              <dt className="text-muted-foreground font-medium">{label}</dt>
              <dd className="min-w-0 break-words">{value}</dd>
            </div>
          ))}
        </dl>
      </TableCell>
    </TableRow>
  )
}

function actorText(event: AuditEventEntry): string {
  if (!event.actor) return '—'
  if (!event.action.startsWith('access_request.')) {
    return displayName(event.actor)
  }
  return [event.actor.name?.trim(), event.actor.email]
    .filter(
      (value, index, values) =>
        Boolean(value) && values.indexOf(value) === index,
    )
    .join(' · ')
}
