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
import { MESSAGES, type TKey } from '~/i18n/messages'
import { truncateCellClassName } from '~/components/form/settings-text-styles'
import { isVisibility } from '~/lib/shareable-types'
import { shortVisibilityLabelKey } from '~/lib/visibility-labels'
import type { SkillPublishSource } from '~/services/skill/skill-manifest.server'

function activityPageLink(page: number): string {
  return `/settings/activity?page=${page}`
}

export default function ActivityPage({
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
  const action = actionText(event, t)
  const subject = subjectText(event, t)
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

function actionText(
  event: AuditEventEntry,
  t: (key: TKey, vars?: Record<string, string | number>) => string,
): string {
  const actionKey = `team.activity.action.${event.action}`
  return actionKey in MESSAGES.en ? t(actionKey as TKey) : event.action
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

function subjectText(
  event: AuditEventEntry,
  t: (key: TKey, vars?: Record<string, string | number>) => string,
): string {
  const d = event.detail
  const user = event.subject ? displayName(event.subject) : null
  switch (event.action) {
    case 'member.remove':
    case 'member.restore':
      return [d.name, d.email].filter(Boolean).join(' · ')
    case 'admin.grant':
    case 'admin.revoke':
      return [
        user,
        d.fromRole && d.toRole
          ? `${roleText(d.fromRole, t)} → ${roleText(d.toRole, t)}`
          : null,
      ]
        .filter(Boolean)
        .join(' · ')
    case 'cli.refresh_credential.issue':
    case 'cli.refresh_credential.revoke':
    case 'cli.refresh_credential.rotate':
    case 'cli.refresh_credential.use_legacy':
      return user ?? t('team.tokens.cli.session')
    case 'owner.transfer':
      return user ?? ''
    case 'assets.transfer':
      return [
        user,
        d.recipientEmail,
        d.artifactCount == null
          ? null
          : t('team.activity.artifactCount', { count: d.artifactCount }),
      ]
        .filter(Boolean)
        .join(' · ')
    case 'plan.change':
      return [d.from, d.to]
        .filter((plan): plan is string => Boolean(plan))
        .map((plan) => planText(plan, t))
        .join(' → ')
    case 'artifact.publisher_adopted':
      return `${d.artifactTitle ?? d.artifactId ?? '—'} · ${d.previousPublisherClientName ?? d.previousPublisherClientId ?? '—'} → ${d.publisherClientName ?? d.publisherClientId ?? '—'}`
    case 'artifact.delete':
      return d.name ?? ''
    case 'bot.destinations.update':
      return user ?? d.name ?? ''
    case 'bot.owner.transfer':
      return [d.name ?? user, d.recipientEmail].filter(Boolean).join(' \u00b7 ')
    case 'bot.project.remove':
      return [d.name ?? user, d.projectName].filter(Boolean).join(' \u00b7 ')
    case 'bot.stop':
      return [
        d.name ?? user,
        d.stopReason === 'unused'
          ? t('team.activity.botStop.unused')
          : d.stopReason === 'destinations-archived'
            ? t('team.activity.botStop.destinationsArchived')
            : d.stopReason === 'owner-left'
              ? t('team.activity.botStop.ownerLeft')
              : null,
      ]
        .filter(Boolean)
        .join(' · ')
    case 'bot.create':
    case 'bot.credential.reissue':
      return d.name ?? user ?? ''
    case 'access_request.created':
      return accessRequestDetails(event, t, [
        requesterText(event),
        d.handlerEmail
          ? t('team.activity.accessRequest.handler', {
              email: d.handlerEmail,
            })
          : null,
      ])
    case 'access_request.email.succeeded':
    case 'access_request.email.failed':
    case 'access_request.slack.succeeded':
    case 'access_request.slack.failed':
      return accessRequestDetails(event, t, [d.recipientEmail])
    case 'access_request.approved':
      return accessRequestDetails(event, t, [
        requesterText(event),
        d.resolutionScope
          ? t(
              d.resolutionScope === 'project'
                ? 'team.activity.accessRequest.scope.project'
                : 'team.activity.accessRequest.scope.artifact',
            )
          : null,
      ])
    case 'access_request.rejected':
      return accessRequestDetails(event, t, [requesterText(event)])
    case 'skill.version.publish':
      return [
        d.name,
        d.skillVersion == null
          ? null
          : t('team.activity.skill.version', { number: d.skillVersion }),
        d.skillSource && Object.hasOwn(SKILL_SOURCE_LABELS, d.skillSource)
          ? t(SKILL_SOURCE_LABELS[d.skillSource as SkillPublishSource], {
              number: d.restoredFrom ?? '?',
              from: d.copiedFromName ?? '?',
            })
          : d.skillSource,
      ]
        .filter(Boolean)
        .join(' · ')
    case 'skill.default.set':
    case 'skill.default.clear':
      return [d.name, skillDefaultLevelText(event, t)]
        .filter(Boolean)
        .join(' · ')
    case 'skill.maintainer.add':
    case 'skill.maintainer.remove':
      return [d.name, user].filter(Boolean).join(' · ')
    case 'skill.owner.transfer':
      return [
        d.name,
        d.keptPrevious ? t('team.activity.skill.keptPrevious') : null,
        `${d.fromName ?? d.from ?? '—'} → ${user ?? d.to ?? '—'}`,
      ]
        .filter(Boolean)
        .join(' · ')
    case 'skill.visibility.change':
      return [
        d.name,
        isVisibility(d.from) && isVisibility(d.to)
          ? `${t(shortVisibilityLabelKey(d.from))} → ${t(shortVisibilityLabelKey(d.to))}`
          : null,
      ]
        .filter(Boolean)
        .join(' · ')
    default:
      return ''
  }
}

const SKILL_SOURCE_LABELS: Record<SkillPublishSource, TKey> = {
  folder: 'team.activity.skill.source.folder',
  github: 'team.activity.skill.source.github',
  to: 'team.activity.skill.source.to',
  follow: 'team.activity.skill.source.follow',
  rollback: 'team.activity.skill.source.rollback',
  restore: 'team.activity.skill.source.restore',
  copy: 'team.activity.skill.source.copy',
}

function skillDefaultLevelText(
  event: AuditEventEntry,
  t: (key: TKey, vars?: Record<string, string | number>) => string,
): string | null {
  const { defaultLevel, projectName } = event.detail
  if (defaultLevel === 'project')
    return projectName
      ? t('team.activity.skill.default.project', { project: projectName })
      : null
  if (defaultLevel === 'user') return t('team.activity.skill.default.user')
  if (defaultLevel === 'workspace')
    return t('team.activity.skill.default.workspace')
  return null
}

function accessRequestDetails(
  event: AuditEventEntry,
  t: (key: TKey, vars?: Record<string, string | number>) => string,
  values: Array<string | null | undefined>,
): string {
  const d = event.detail
  const requestId = d.accessRequestId
    ? t('team.activity.accessRequest.id', {
        id: d.accessRequestId.slice(0, 8),
      })
    : null
  const project = d.projectName
    ? t('team.activity.accessRequest.project', { project: d.projectName })
    : null
  return [d.artifactTitle, project, ...values, requestId]
    .filter(Boolean)
    .join(' · ')
}

function requesterText(event: AuditEventEntry): string | null {
  const { requesterName, requesterEmail } = event.detail
  if (!requesterName) return requesterEmail ?? null
  return requesterEmail ? `${requesterName} (${requesterEmail})` : requesterName
}

function roleText(role: string, t: (key: TKey) => string): string {
  const labels: Record<string, string> = {
    owner: 'team.members.role.owner',
    admin: 'team.members.role.admin',
    member: 'team.members.role.member',
  }
  return labels[role] ? t(labels[role] as TKey) : role
}

function planText(plan: string, t: (key: TKey) => string): string {
  const labels: Record<string, string> = {
    free: 'billing.plan.free',
    plus: 'billing.plan.plus',
    team: 'billing.plan.team',
  }
  return labels[plan] ? t(labels[plan] as TKey) : plan
}
