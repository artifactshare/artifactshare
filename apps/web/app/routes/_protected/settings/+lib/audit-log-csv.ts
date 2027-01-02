import type { TKey } from '~/i18n/messages'
import type { AuditLogEntry } from '~/lib/audit-log'
import { formatAuditTime } from '~/lib/audit-log-time'
import { bindI18n, type Locale } from '~/lib/i18n'
import { auditActionText, auditSubjectText } from './audit-event-text'

const COLUMNS = [
  'timeLocal',
  'timeUtc',
  'action',
  'actionKey',
  'actorEmail',
  'actorName',
  'via',
  'client',
  'targetName',
  'targetId',
  'targetEmail',
  'details',
] as const

type Row = Record<(typeof COLUMNS)[number], string | null | undefined>

const BYTE_ORDER_MARK = '\uFEFF'
const SPREADSHEET_FORMULA = /^[=+\-@＝＋－＠\t\r\n]/u

function cell(value: string | null | undefined): string {
  const text = value ?? ''
  const inert = SPREADSHEET_FORMULA.test(text) ? `'${text}` : text
  return /[",\r\n]/u.test(inert) ? `"${inert.replaceAll('"', '""')}"` : inert
}

const line = (values: Array<string | null | undefined>) =>
  `${values.map(cell).join(',')}\r\n`

export function auditLogCsvHeader(locale: Locale, timeZone: string): string {
  const { t } = bindI18n(locale)
  return (
    BYTE_ORDER_MARK +
    line(
      COLUMNS.map((column) =>
        column === 'timeLocal'
          ? t('team.audit.time', { timeZone })
          : t(`team.audit.csv.${column}` as TKey),
      ),
    )
  )
}

export function auditLogCsvRows(
  entries: AuditLogEntry[],
  locale: Locale,
  timeZone: string,
): string {
  const { t } = bindI18n(locale)
  return entries
    .map((entry) => {
      const row: Row = {
        timeLocal: formatAuditTime(entry.createdAt, timeZone),
        timeUtc: entry.createdAt,
        action: auditActionText(entry.action, t),
        actionKey: entry.action,
        actorEmail: entry.actorEmail,
        actorName: entry.actorName,
        via: entry.via && t(`team.audit.via.${entry.via}`),
        client: entry.clientName,
        targetName: entry.targetName,
        targetId: entry.targetId,
        targetEmail: entry.detail.targetEmail,
        details: auditSubjectText(entry, t),
      }
      return line(COLUMNS.map((column) => row[column]))
    })
    .join('')
}
