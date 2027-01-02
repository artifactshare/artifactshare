import { DownloadSimpleIcon, FunnelSimpleIcon } from '@phosphor-icons/react'
import { Link, useNavigation } from 'react-router'
import { Button } from '@artifactshare/ui/button'
import { cn } from '@artifactshare/ui/utils'
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@artifactshare/ui/table'
import { BotBadge } from '~/components/app/user-kind-badge'
import { SettingsPage } from '~/components/form/settings-page'
import { SettingsSection } from '~/components/form/settings-section'
import { inlineLinkClassName } from '~/components/form/settings-text-styles'
import { TableEmptyRow } from '~/components/form/table-empty-row'
import { TeamMuted, TeamMutedParagraph } from '~/components/form/team-muted'
import { Inline } from '~/components/layout/inline'
import { useT } from '~/hooks/use-t'
import type { TKey } from '~/i18n/messages'
import {
  type AuditLogEntry,
  type AuditLogFilters,
  type AuditLogPage as AuditLogPageData,
  auditLogSearch,
} from '~/lib/audit-log'
import { formatAuditTime } from '~/lib/audit-log-time'
import { auditActionText, auditSubjectText } from '../+lib/audit-event-text'
import { AuditLogFilterForm } from './audit-log-filters'

const PATH = '/settings/activity'

const COLUMNS = [
  'team.audit.person.header',
  'team.audit.action',
  'team.audit.target',
  'team.audit.via',
] as const

const WRAPPING = 'max-w-72 [overflow-wrap:anywhere] whitespace-normal'
const COLUMN_CLASS_NAMES: Record<(typeof COLUMNS)[number], string> = {
  'team.audit.person.header': WRAPPING,
  'team.audit.action': WRAPPING,
  'team.audit.target': WRAPPING,
  'team.audit.via': 'max-w-32',
}

const SELF_DESCRIBED_KINDS = new Set(['shareable', 'project'])

export function AuditLogPage({ data }: { data: AuditLogPageData }) {
  const { t } = useT()
  const { filters, entries, before, isFirstPage, people, timeZone } = data
  const filtered = Object.values(filters).some(Boolean)
  return (
    <SettingsPage>
      <SettingsSection
        title={t('team.activity.title')}
        description={t('team.audit.body')}
        actions={
          <Button asChild variant="outline" size="sm">
            <a href={`${PATH}/export${auditLogSearch(filters)}`} download>
              <DownloadSimpleIcon />
              {t(filtered ? 'team.audit.export.filtered' : 'team.audit.export')}
            </a>
          </Button>
        }
      >
        <AuditLogFilterForm
          filters={filters}
          people={people}
          filtered={filtered}
        />
        <ResultStatus shown={entries.length} more={before !== null} />
        <Table>
          <TableHeader className="content-narrow:hidden">
            <TableRow>
              <TableHead>{t('team.audit.time', { timeZone })}</TableHead>
              {COLUMNS.map((column) => (
                <TableHead key={column}>{t(column)}</TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {entries.map((entry) => (
              <AuditLogRow
                key={entry.id}
                entry={entry}
                filters={filters}
                timeZone={timeZone}
                origin={data.origin}
              />
            ))}
            {entries.length === 0 ? (
              <TableEmptyRow colSpan={COLUMNS.length + 1}>
                {t(emptyTextKey(filters, filtered))}
              </TableEmptyRow>
            ) : null}
          </TableBody>
        </Table>
        {before || !isFirstPage ? (
          <Inline gap="2" justify="end">
            {isFirstPage ? null : (
              <Button asChild variant="outline" size="sm">
                <Link to={`${PATH}${auditLogSearch(filters)}`}>
                  {t('team.audit.newest')}
                </Link>
              </Button>
            )}
            {before ? (
              <Button asChild variant="outline" size="sm">
                <Link to={`${PATH}${auditLogSearch(filters, before)}`}>
                  {t('team.audit.older')}
                </Link>
              </Button>
            ) : null}
          </Inline>
        ) : null}
      </SettingsSection>
    </SettingsPage>
  )
}

function emptyTextKey({ from, to }: AuditLogFilters, filtered: boolean): TKey {
  if (from && to && from > to) return 'team.audit.empty.reversed'
  return filtered ? 'team.audit.empty.filtered' : 'team.audit.empty'
}

function ResultStatus({ shown, more }: { shown: number; more: boolean }) {
  const { t } = useT()
  const loading = useNavigation().location?.pathname === PATH
  return (
    <TeamMutedParagraph role="status" className="m-0 empty:hidden">
      {loading
        ? t('team.audit.loading')
        : shown === 0
          ? null
          : t(more ? 'team.audit.shown.more' : 'team.audit.shown', {
              count: shown,
            })}
    </TeamMutedParagraph>
  )
}

function AuditLogRow({
  entry,
  filters,
  timeZone,
  origin,
}: {
  entry: AuditLogEntry
  filters: AuditLogFilters
  timeZone: string
  origin: string
}) {
  const { t } = useT()
  const time = (
    <time dateTime={entry.createdAt} className="tabular-nums">
      {formatAuditTime(entry.createdAt, timeZone)}
    </time>
  )
  const values = [
    <ActorCell key="actor" entry={entry} filters={filters} />,
    auditActionText(entry.action, t),
    <TargetCell key="target" entry={entry} filters={filters} origin={origin} />,
    <ChannelCell key="via" entry={entry} />,
  ]
  return (
    <TableRow>
      <TableCell className="content-narrow:hidden align-top">{time}</TableCell>
      {COLUMNS.map((column, index) => (
        <TableCell
          key={column}
          className={cn(
            'content-narrow:hidden align-top',
            COLUMN_CLASS_NAMES[column],
          )}
        >
          {values[index]}
        </TableCell>
      ))}
      <TableCell
        className="content-narrow:table-cell hidden whitespace-normal"
        colSpan={COLUMNS.length + 1}
      >
        <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
          <dt className="text-muted-foreground">
            {t('team.audit.time', { timeZone })}
          </dt>
          <dd>{time}</dd>
          {COLUMNS.map((column, index) => (
            <div key={column} className="contents">
              <dt className="text-muted-foreground">{t(column)}</dt>
              <dd className="min-w-0 [overflow-wrap:anywhere]">
                {values[index]}
              </dd>
            </div>
          ))}
        </dl>
      </TableCell>
    </TableRow>
  )
}

function FilterLink({
  filters,
  label,
  children,
}: {
  filters: AuditLogFilters
  label: string
  children: string
}) {
  return (
    <Link
      className={inlineLinkClassName}
      to={`${PATH}${auditLogSearch(filters)}`}
      aria-label={label}
      title={label}
    >
      {children}
      <FunnelSimpleIcon className="ml-1 inline size-3.5" aria-hidden />
    </Link>
  )
}

function ActorCell({
  entry,
  filters,
}: {
  entry: AuditLogEntry
  filters: AuditLogFilters
}) {
  const { t } = useT()
  const { actorEmail, actorName, actorIsBot, via } = entry
  if (!actorEmail) {
    const isVisitor =
      via === 'web' &&
      ['artifact.view', 'artifact.download', 'auth.sign_in_failed'].includes(
        entry.action,
      )
    return t(
      isVisitor
        ? 'team.audit.anonymous'
        : via === 'system'
          ? 'team.audit.via.system'
          : 'team.audit.unknown',
    )
  }
  const name = actorName?.trim()
  return (
    <>
      <Inline gap="1" wrap>
        <FilterLink
          filters={{ ...filters, person: actorEmail }}
          label={t('team.audit.showPerson', { name: name || actorEmail })}
        >
          {name || actorEmail}
        </FilterLink>
        {actorIsBot ? <BotBadge /> : null}
      </Inline>
      {name && !actorIsBot ? (
        <TeamMuted className="whitespace-normal">{actorEmail}</TeamMuted>
      ) : null}
    </>
  )
}

function TargetCell({
  entry,
  filters,
  origin,
}: {
  entry: AuditLogEntry
  filters: AuditLogFilters
  origin: string
}) {
  const { t } = useT()
  const details = auditSubjectText(entry, t)
  const { targetKind, targetId, targetName } = entry
  if (targetKind === 'workspace') return details || '—'
  if (!targetName || details === targetName) return details || targetId || '—'
  if (!details && !SELF_DESCRIBED_KINDS.has(targetKind)) return targetName
  const describesItself =
    SELF_DESCRIBED_KINDS.has(targetKind) && !details.startsWith(targetName)
  return (
    <>
      {describesItself ? (
        targetKind === 'shareable' && targetId ? (
          <FilterLink
            filters={{ ...filters, file: `${origin}/a/${targetId}` }}
            label={t('team.audit.showFile', { name: targetName })}
          >
            {targetName}
          </FilterLink>
        ) : (
          targetName
        )
      ) : null}
      {details ? (
        describesItself ? (
          <TeamMuted className="whitespace-normal">{details}</TeamMuted>
        ) : (
          details
        )
      ) : null}
    </>
  )
}

function ChannelCell({ entry }: { entry: AuditLogEntry }) {
  const { t } = useT()
  if (!entry.via) return <>{t('team.audit.unknown')}</>
  return (
    <>
      {t(`team.audit.via.${entry.via}` as TKey)}
      {entry.clientName ? (
        <TeamMuted title={entry.clientName}>{entry.clientName}</TeamMuted>
      ) : null}
    </>
  )
}
