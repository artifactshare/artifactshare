import { parseSubmission } from '@conform-to/react/future'
import { data } from 'react-router'
import { z } from 'zod'
import { readSlackInstallFailure } from '~/lib/slack-install-notice.server'
import { settingsFailure } from '~/lib/settings-submission'
import { runConfirmedMutation } from '~/lib/interrupted-submission'
import { confirmationResult } from '~/lib/settings-confirmation'
import type { Route } from './+types/integrations'
import { stringValue } from '~/lib/form'
import { validateForm } from '~/lib/forms'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import {
  deleteWorkspaceSlackConnection,
  listWorkspaceSlackConnections,
} from '~/services/slack/slack.server'
import { gitHubAppForWorkspace } from '~/services/github-app/github-app-env.server'
import {
  listGitHubInstallationsForAdmin,
  unlinkGitHubInstallation,
} from '~/services/github-app/github-installations.server'
import IntegrationsPage, {
  type IntegrationsLoaderData,
} from '../+components/integrations-page'
import { pageTitleMeta } from '~/lib/page-title'

// React Router passes loaderData only to a default export declared here.
export default IntegrationsPage

export async function loader({ request, context }: Route.LoaderArgs) {
  const user = requireUser(context)
  const db = createDb()
  const [connections, notice, github] = await Promise.all([
    listWorkspaceSlackConnections(db, user.workspaceId),
    readSlackInstallFailure(request),
    readGitHubInstallations(db, user),
  ])
  return data<IntegrationsLoaderData>(
    { connections, github, ...(notice && { launchFailure: notice.code }) },
    notice ? { headers: { 'Set-Cookie': notice.clearCookie } } : {},
  )
}

async function readGitHubInstallations(
  db: ReturnType<typeof createDb>,
  user: { id: string; workspaceId: string },
) {
  if (!(await gitHubAppForWorkspace(user.workspaceId))) return null
  const installations = await listGitHubInstallationsForAdmin(db, user)
  return installations && { installations }
}

const IntegrationsFormSchema = z.discriminatedUnion('intent', [
  z.object({
    intent: z.literal('disconnect-slack'),
    connectionId: z.string().min(1),
  }),
  z.object({
    intent: z.literal('unlink-github'),
    installationId: z.number().int().positive(),
  }),
])

const CONFIRMED_INTENTS = ['disconnect-slack', 'unlink-github']

export async function action({ request, context }: Route.ActionArgs) {
  const form = await request.formData()
  const intent = stringValue(form.get('intent')) ?? ''
  const submission = validateForm(
    IntegrationsFormSchema,
    parseSubmission(form).payload,
  ).value
  const submit = async () => {
    const user = requireUser(context)
    if (!submission) return settingsFailure(intent, 'invalid')
    if (submission.intent === 'unlink-github') {
      const { installationId } = submission
      const unlinked = await unlinkGitHubInstallation(
        createDb(),
        user,
        installationId,
      )
      if (unlinked.kind !== 'ok') return settingsFailure(intent, unlinked.kind)
      return data(
        {
          ok: true as const,
          code: 'github-unlinked',
          intent: submission.intent,
          installationId,
        },
        { status: 200 },
      )
    }
    const { connectionId } = submission
    const result = await deleteWorkspaceSlackConnection(
      createDb(),
      user,
      connectionId,
    )
    if (result.kind !== 'ok') return settingsFailure(intent, result.kind)
    return data(
      {
        ok: true as const,
        code: 'slack-disconnected',
        intent: submission.intent,
        connectionId,
      },
      { status: 200 },
    )
  }
  return CONFIRMED_INTENTS.includes(intent)
    ? runConfirmedMutation(submit)
    : submit()
}

export async function clientAction({
  request,
  serverAction,
}: Route.ClientActionArgs) {
  const intent = (await request.clone().formData()).get('intent')
  return typeof intent === 'string' && CONFIRMED_INTENTS.includes(intent)
    ? confirmationResult(intent, serverAction)
    : serverAction()
}

export const meta = pageTitleMeta('team.integrations')
