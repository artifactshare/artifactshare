import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import type { Route } from './+types/recipients'
import type { RecipientSearchData } from '~/lib/team-management'
import { readConfirmationResource } from '~/lib/session-expired'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { searchAssetTransferRecipients } from '~/services/workspace/team-management.server'
import { requireWorkspaceAdmin } from '~/services/workspace/workspace-roles.server'

export const middleware = [requireUserApiMiddleware]

export function clientLoader({ serverLoader }: Route.ClientLoaderArgs) {
  return readConfirmationResource(serverLoader)
}

export async function loader({
  request,
  context,
}: Route.LoaderArgs): Promise<RecipientSearchData> {
  const user = requireUser(context)
  const url = new URL(request.url)
  const query = url.searchParams.get('q')?.trim() ?? ''
  const exclude = url.searchParams.get('exclude') ?? undefined

  try {
    const db = createDb()
    const authorized = await requireWorkspaceAdmin(db, user)
    if (authorized.kind !== 'ok') {
      return { query, recipients: [], total: 0 }
    }

    const result = await searchAssetTransferRecipients(db, user.workspaceId, {
      query,
      excludeUserIds: [user.id, ...(exclude ? [exclude] : [])],
    })
    return { query, ...result }
  } catch (error) {
    logErrorDiagnostic('recipient_search_failed', error)
    return { query, recipients: [], total: 0, failed: true }
  }
}
