import { redirect } from 'react-router'
import { requireUser } from '~/middleware/context'
import { requireWorkspaceAdmin } from '~/modules/access'
import { createDb } from '~/services/db.server'
import { gitHubAppForWorkspace } from '~/services/github-app/github-app-env.server'
import { signGitHubLinkState } from '~/services/github-app/github-installations.server'
import type { Route } from './+types/integrations.github.install'

export async function loader({ context }: Route.LoaderArgs) {
  const user = requireUser(context)
  const config = await gitHubAppForWorkspace(user.workspaceId)
  if (!config) return new Response('Not found', { status: 404 })
  const adminCheck = await requireWorkspaceAdmin(createDb(), user)
  if (adminCheck.kind !== 'ok')
    return redirect(`/settings/integrations?status=${adminCheck.kind}`)
  const target = new URL(
    `https://github.com/apps/${encodeURIComponent(config.slug)}/installations/new`,
  )
  target.searchParams.set('state', await signGitHubLinkState(config, user))
  return redirect(target.toString())
}
