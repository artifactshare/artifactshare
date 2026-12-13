import { parseSubmission } from '@conform-to/react/future'
import { z } from 'zod'
import type { Route } from './+types/projects.$id.slack'
import { validateForm } from '~/lib/forms'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { findWorkspaceProject } from '~/modules/organize'
import {
  clearContainerSlackChannel,
  getContainerSlackChannel,
} from '~/services/slack/slack-notifications.server'

const SlackChannelFormSchema = z.object({
  intent: z.literal('clear-slack-channel'),
})

export async function loader({ params, context }: Route.LoaderArgs) {
  const user = requireUser(context)
  const db = createDb()
  const id = params.id
  if (!id || !(await findWorkspaceProject(db, user.workspaceId, id, user)))
    throw new Response('Not found', { status: 404 })
  const current = await getContainerSlackChannel(db, id)
  return { current: current ?? null }
}

export async function action({ request, params, context }: Route.ActionArgs) {
  const user = requireUser(context)
  const db = createDb()
  const id = params.id
  if (!id || !(await findWorkspaceProject(db, user.workspaceId, id, user)))
    throw new Response('Not found', { status: 404 })
  const submission = validateForm(
    SlackChannelFormSchema,
    parseSubmission(await request.formData()).payload,
  ).value
  if (!submission) throw new Response('Unknown intent', { status: 400 })
  await clearContainerSlackChannel(db, id)
  return { intent: submission.intent, ok: true }
}

export default function SlackProjectRoute() {
  return null
}
