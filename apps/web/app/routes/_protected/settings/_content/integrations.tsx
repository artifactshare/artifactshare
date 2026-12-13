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
import IntegrationsPage, {
  type IntegrationsLoaderData,
} from '../+components/integrations-page'
import { pageTitleMeta } from '~/lib/page-title'

// React Router passes loaderData only to a default export declared here.
export default IntegrationsPage

export async function loader({ request, context }: Route.LoaderArgs) {
  const user = requireUser(context)
  const [connections, notice] = await Promise.all([
    listWorkspaceSlackConnections(createDb(), user.workspaceId),
    readSlackInstallFailure(request),
  ])
  return data<IntegrationsLoaderData>(
    { connections, ...(notice && { launchFailure: notice.code }) },
    notice ? { headers: { 'Set-Cookie': notice.clearCookie } } : {},
  )
}

const IntegrationsFormSchema = z.object({
  intent: z.literal('disconnect-slack'),
  connectionId: z.string().min(1),
})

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
    const { connectionId } = submission
    const result = await deleteWorkspaceSlackConnection(
      createDb(),
      user,
      connectionId,
    )
    if (result.kind !== 'ok') return settingsFailure(intent, result.kind)
    return data(
      { ok: true as const, code: 'slack-disconnected', intent, connectionId },
      { status: 200 },
    )
  }
  return intent === 'disconnect-slack' ? runConfirmedMutation(submit) : submit()
}

export async function clientAction({
  request,
  serverAction,
}: Route.ClientActionArgs) {
  const intent = (await request.clone().formData()).get('intent')
  return intent === 'disconnect-slack'
    ? confirmationResult(intent, serverAction)
    : serverAction()
}

export const meta = pageTitleMeta('team.integrations')
