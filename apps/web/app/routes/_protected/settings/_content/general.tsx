import { parseSubmission, report } from '@conform-to/react/future'
import { data } from 'react-router'
import type { Route } from './+types/general'
import { stringValue } from '~/lib/form'
import { validateForm } from '~/lib/forms'
import {
  interruptedReport,
  interruptible,
  runConfirmedMutation,
} from '~/lib/interrupted-submission'
import { settingsFailure } from '~/lib/settings-submission'
import { workspaceNameFormSchema } from '~/lib/workspace-name-form'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import { loadWorkspaceOwner, updateWorkspaceName } from '~/modules/membership'
import GeneralPage, {
  type GeneralLoaderData,
} from '../+components/general-page'
import { pageTitleMeta } from '~/lib/page-title'

// React Router passes loaderData only to a default export declared here.
export default GeneralPage

export async function loader({
  context,
}: Route.LoaderArgs): Promise<GeneralLoaderData> {
  const user = requireUser(context)
  return { owner: await loadWorkspaceOwner(createDb(), user.workspaceId) }
}

export function action(args: Route.ActionArgs) {
  return runConfirmedMutation(() => respond(args))
}

async function respond({ request, context }: Route.ActionArgs) {
  const user = requireUser(context)
  const form = await request.formData()
  const intent = stringValue(form.get('intent')) ?? ''
  if (intent !== 'update-workspace-name')
    return settingsFailure(intent, 'invalid')
  const submission = parseSubmission(form)
  const { error, value } = validateForm(
    workspaceNameFormSchema,
    submission.payload,
  )
  if (!value)
    return data(
      { intent, result: report(submission, { error }) },
      { status: 400 },
    )
  const result = await updateWorkspaceName(
    createDb(),
    user,
    value.workspaceName,
  )
  return result.kind === 'ok'
    ? data({ ok: true as const, intent, code: result.kind }, { status: 200 })
    : settingsFailure(intent, result.kind)
}

export function clientAction(args: Route.ClientActionArgs) {
  return interruptible(args, (submission) => ({
    intent: 'update-workspace-name',
    result: interruptedReport(submission, 'settings.submissionInterrupted'),
  }))
}

export const meta = pageTitleMeta('team.general')
