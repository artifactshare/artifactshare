import type { Route } from './+types/activity.export'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { parseAuditLogFilters } from '~/lib/audit-log'
import { localDayKeyFromTimezone, nowIso } from '~/lib/datetime'
import { getLocale } from '~/lib/i18n.server'
import { getViewerTimezone } from '~/lib/viewer-timezone.server'
import {
  auditLogEnabled,
  recordAuditLogRead,
} from '~/services/audit/access-log.server'
import { openAuditLog } from '~/services/audit/audit-log.server'
import { auditLogCsvHeader, auditLogCsvRows } from '../+lib/audit-log-csv'
import { requireSettingsAdminPage } from '../+lib/settings-admin.server'

const ROWS_PER_READ = 2_000

export async function loader({ request, context }: Route.LoaderArgs) {
  requireSettingsAdminPage(context)
  const { id: userId, workspaceId, locale: userLocale } = requireUser(context)
  if (!(await auditLogEnabled(workspaceId)))
    throw new Response('Not found', { status: 404 })

  const db = createDb()
  const filters = parseAuditLogFilters(new URL(request.url).searchParams)
  const timeZone = getViewerTimezone(request)
  const locale = getLocale(request, userLocale)
  await recordAuditLogRead(db, 'audit_log.export', {
    workspaceId,
    userId,
    filters,
  })

  const read = await openAuditLog(db, { workspaceId, filters, timeZone })
  const encoder = new TextEncoder()
  let before: string | null = null
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(auditLogCsvHeader(locale, timeZone)))
    },
    async pull(controller) {
      const page = await read({ before, limit: ROWS_PER_READ })
      controller.enqueue(
        encoder.encode(auditLogCsvRows(page.entries, locale, timeZone)),
      )
      before = page.before
      if (before === null) controller.close()
    },
  })
  const day = localDayKeyFromTimezone(nowIso(), timeZone)
  return new Response(body, {
    headers: {
      'Content-Type': 'text/csv; charset=utf-8',
      'Content-Disposition': `attachment; filename="audit-log-${day}.csv"`,
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  })
}
