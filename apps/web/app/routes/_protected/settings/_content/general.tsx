import { data } from 'react-router'
import { z } from 'zod'
import type { Route } from './+types/general'
import { parseForm, stringValue } from '~/lib/form'
import { settingsFailure } from '~/lib/settings-submission'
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
  const db = createDb()
  return { owner: await loadWorkspaceOwner(db, user.workspaceId) }
}

const GeneralFormSchema = z.object({
  intent: z.literal('update-workspace-name'),
  workspaceName: z.string().default(''),
})

export async function action({ request, context }: Route.ActionArgs) {
  const user = requireUser(context)
  const form = await request.formData()
  const intent = stringValue(form.get('intent')) ?? ''
  const submission = parseForm(form, GeneralFormSchema)
  if (!submission) {
    return data({ ok: false, intent, code: 'invalid' }, { status: 400 })
  }
  const result = await updateWorkspaceName(
    createDb(),
    user,
    submission.workspaceName,
  )
  return result.kind === 'ok'
    ? data(
        { ok: true as const, intent: submission.intent, code: result.kind },
        { status: 200 },
      )
    : settingsFailure(submission.intent, result.kind)
}

export const meta = pageTitleMeta('team.general')
