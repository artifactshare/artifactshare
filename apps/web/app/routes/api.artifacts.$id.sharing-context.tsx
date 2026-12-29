import { requireUserApiMiddleware } from '~/middleware/auth'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import {
  allowsVisibility,
  availableVisibilitiesFor,
  defaultVisibilityFor,
} from '~/lib/shareable-types'
import { loadWorkspaceLinkPolicy, listGrants } from '~/modules/sharing'
import { checkAnonymousLinkAccess, ownedShareables } from '~/modules/access'
import { firstShareSlackChannel } from '~/services/slack/slack-notifications.server'
import { isOrgWorkspace } from '~/lib/user'
import type { Route } from './+types/api.artifacts.$id.sharing-context'
export const middleware = [requireUserApiMiddleware]
export async function loader({ params, context }: Route.LoaderArgs) {
  const user = requireUser(context)
  const db = createDb()
  const s = await ownedShareables(db, user.id)
    .select([
      'id',
      'artifact_kind',
      'owner_user_id',
      'visibility',
      'workspace_id',
      'link_expires_at',
      'container_id',
    ])
    .where('id', '=', params.id)
    .executeTakeFirst()
  if (!s) throw new Response('Not found', { status: 404 })
  const [c, policy, grants, linkAccess, slackChannel] = await Promise.all([
    db
      .selectFrom('artifact_containers')
      .select(['kind', 'base_visibility'])
      .where('id', '=', s.container_id)
      .executeTakeFirst(),
    loadWorkspaceLinkPolicy(db, s.workspace_id),
    listGrants(db, user, s.id),
    s.visibility === 'link' ? checkAnonymousLinkAccess(db, s.id) : null,
    s.visibility === 'private'
      ? firstShareSlackChannel(db, user.id, s.id)
      : null,
  ])
  return Response.json({
    defaultVisibility: defaultVisibilityFor(
      isOrgWorkspace(user),
      c?.kind === 'project' ? 'project' : 'inbox',
    ),
    visibility: s.visibility,
    availableVisibilities: availableVisibilitiesFor(
      isOrgWorkspace(user),
      c?.kind === 'project' ? 'project' : 'inbox',
    ).filter((visibility) => allowsVisibility(s.artifact_kind, visibility)),
    grants: grants.kind === 'ok' ? grants.grants : [],
    projectBaseVisibility: c?.kind === 'project' ? c.base_visibility : null,
    linkExpired:
      linkAccess?.kind === 'expired' ||
      (linkAccess?.kind === 'suspended' && linkAccess.expired),
    linkSuspended: linkAccess?.kind === 'suspended',
    workspaceHd: user.hd,
    linkSharingAvailable:
      allowsVisibility(s.artifact_kind, 'link') &&
      (policy?.linkSharingEnabled ?? false),
    firstShareSlackChannel: slackChannel,
    linkExpiresAt: s.link_expires_at,
    linkExpiryDefaultDays: policy?.linkExpiryDefaultDays ?? null,
    linkExpiryMaxDays: policy?.linkExpiryMaxDays ?? null,
  })
}
