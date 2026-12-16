import { redirect } from 'react-router'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { gitHubAppForWorkspace } from '~/services/github-app/github-app-env.server'
import {
  completeGitHubLink,
  type GitHubLinkResult,
} from '~/services/github-app/github-installations.server'
import type { Route } from './+types/integrations.github.callback'

const RETURN_STATUS: Record<GitHubLinkResult['kind'], string> = {
  linked: 'github-linked',
  'invalid-state': 'github-link-failed',
  'github-failed': 'github-link-failed',
  forbidden: 'forbidden',
  'not-authorized': 'github-not-authorized',
  'in-use': 'github-installation-in-use',
}

const settingsReturn = (status: string) =>
  redirect(`/settings/integrations?status=${status}`)

export async function loader({ request, context }: Route.LoaderArgs) {
  const user = requireUser(context)
  const config = await gitHubAppForWorkspace(user.workspaceId)
  if (!config) return new Response('Not found', { status: 404 })
  const params = new URL(request.url).searchParams
  if (params.get('setup_action') === 'request')
    return settingsReturn('github-link-requested')
  const installationId = Number(params.get('installation_id'))
  const state = params.get('state')
  const code = params.get('code')
  if (!Number.isSafeInteger(installationId) || installationId <= 0)
    return settingsReturn('github-link-failed')
  if (!state || !code) return settingsReturn('github-link-failed')
  const result = await completeGitHubLink({
    db: createDb(),
    config,
    actor: user,
    installationId,
    state,
    code,
  })
  return settingsReturn(RETURN_STATUS[result.kind])
}
