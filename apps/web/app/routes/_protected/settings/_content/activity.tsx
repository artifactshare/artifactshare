import type { Route } from './+types/activity'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { requireSettingsAdminPage } from '../+lib/settings-admin.server'
import { loadAuditEventsPage } from '~/modules/membership'
import { parsePageParam } from '~/lib/pagination'
import { type AuditLogPage, parseAuditLogFilters } from '~/lib/audit-log'
import type { AuditEventsPageResult } from '~/lib/team-management'
import { getViewerTimezone } from '~/lib/viewer-timezone.server'
import {
  auditLogEnabled,
  recordAuditLogRead,
} from '~/services/audit/access-log.server'
import {
  listAuditLogPeople,
  openAuditLog,
} from '~/services/audit/audit-log.server'
import ActivityPage from '../+components/activity-page'
import { pageTitleMeta } from '~/lib/page-title'

// React Router passes loaderData only to a default export declared here.
export default ActivityPage

const PAGE_SIZE = 50

export async function loader({
  request,
  context,
}: Route.LoaderArgs): Promise<AuditEventsPageResult | AuditLogPage> {
  requireSettingsAdminPage(context)
  const { id: userId, workspaceId } = requireUser(context)
  const { origin, searchParams: params } = new URL(request.url)
  const db = createDb()
  if (!(await auditLogEnabled(workspaceId)))
    return loadAuditEventsPage(db, workspaceId, parsePageParam(params))

  const filters = parseAuditLogFilters(params)
  const timeZone = getViewerTimezone(request)
  const before = params.get('before')
  const [page, people] = await Promise.all([
    openAuditLog(db, { workspaceId, filters, timeZone }).then((read) =>
      read({ before, limit: PAGE_SIZE }),
    ),
    listAuditLogPeople(db, workspaceId),
    recordAuditLogRead(db, 'audit_log.view', { workspaceId, userId, filters }),
  ])
  return { ...page, filters, people, timeZone, origin, isFirstPage: !before }
}

export const meta = pageTitleMeta('team.activity')
