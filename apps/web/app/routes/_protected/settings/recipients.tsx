import { logErrorDiagnostic } from '~/lib/error-diagnostics.server'
import type { Route } from './+types/recipients'
import type { RecipientSearchData } from '~/lib/team-management'
import { readConfirmationResource } from '~/lib/session-expired'
import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import {
  searchAssetTransferRecipients,
  viewerControlsBot,
} from '~/modules/membership'
import { requireWorkspaceAdmin } from '~/modules/access'
import { searchSkillCandidates } from '~/services/skill/skill-maintainers.server'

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
  const botUserId = url.searchParams.get('bot')
  const skillId = url.searchParams.get('skill')
  const skillRole =
    url.searchParams.get('skill_role') === 'owner' ? 'owner' : 'maintainer'

  try {
    const db = createDb()
    if (skillId) {
      const found = await searchSkillCandidates(
        db,
        user,
        skillId,
        query,
        skillRole,
      )
      return { query, ...(found ?? { recipients: [], total: 0 }) }
    }
    const authorized = botUserId
      ? await viewerControlsBot(db, user, botUserId)
      : (await requireWorkspaceAdmin(db, user)).kind === 'ok'
    if (!authorized) {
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
