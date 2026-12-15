import { parseSubmission, report } from '@conform-to/react/future'
import { data } from 'react-router'
import type { Route } from './+types/workspace-skills'
import type { TKey } from '~/i18n/messages'
import {
  NO_SKILL,
  refusedSkill,
  workspaceSkillsFormSchema,
} from '~/lib/default-skill-form'
import { isFlagOn } from '~/lib/feature-flags.server'
import { stringValue } from '~/lib/form'
import { validateForm } from '~/lib/forms'
import {
  interruptedReport,
  interruptible,
  runConfirmedMutation,
} from '~/lib/interrupted-submission'
import { pageTitleMeta } from '~/lib/page-title'
import { settingsFailure } from '~/lib/settings-submission'
import { requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import {
  membersWithoutOwnDefault,
  updateWorkspaceSkillSettings,
  workspaceSkillChoices,
  workspaceSkillSettings,
} from '~/services/skill/workspace-skill-settings.server'
import {
  markOfficial,
  officialIdsAmong,
} from '~/services/skill/skill-official.server'
import WorkspaceSkillsPage, {
  type WorkspaceSkillsLoaderData,
} from '../+components/workspace-skills-page'

export default WorkspaceSkillsPage

async function requireSkills(workspaceId: string) {
  if (!(await isFlagOn('skills', { workspaceId })))
    throw new Response('Not found', { status: 404 })
}

export async function loader({
  context,
}: Route.LoaderArgs): Promise<WorkspaceSkillsLoaderData> {
  const user = requireUser(context)
  await requireSkills(user.workspaceId)
  const db = createDb()
  const [settings, choices, fallbackCount] = await Promise.all([
    workspaceSkillSettings(db, user),
    workspaceSkillChoices(db, user),
    membersWithoutOwnDefault(db, user.workspaceId),
  ])
  const officials = await officialIdsAmong(
    db,
    { user, agent: null },
    choices.map((choice) => choice.id),
  )
  return {
    choices: choices.map((choice) => markOfficial(choice, officials)),
    defaultSkillId: settings.defaultSkill?.id ?? null,
    followSources: settings.followSources,
    fallbackCount,
  }
}

const FIELD_REFUSALS: Partial<Record<string, TKey>> = {
  'skill-not-found': 'settings.skills.notFound',
  'skill-not-shared-with-workspace': 'settings.skills.notShared',
}

export function action(args: Route.ActionArgs) {
  return runConfirmedMutation(() => respond(args))
}

async function respond({ request, context }: Route.ActionArgs) {
  const user = requireUser(context)
  await requireSkills(user.workspaceId)
  const form = await request.formData()
  const intent = stringValue(form.get('intent')) ?? ''
  if (intent !== 'update-skill-settings')
    return settingsFailure(intent, 'invalid')
  const submission = parseSubmission(form)
  const { error, value } = validateForm(
    workspaceSkillsFormSchema,
    submission.payload,
  )
  if (!value)
    return data(
      { intent, result: report(submission, { error }) },
      { status: 400 },
    )
  const result = await updateWorkspaceSkillSettings(createDb(), user, {
    defaultSkillId:
      value.defaultSkillId === NO_SKILL ? null : value.defaultSkillId,
    followSources: value.followSources === 'on',
  })
  if (result.kind === 'ok')
    return data(
      { ok: true as const, intent, code: 'skills-saved' as const },
      { status: 200 },
    )
  const refusal = FIELD_REFUSALS[result.kind]
  if (!refusal) return settingsFailure(intent, result.kind)
  return data(
    { intent, result: refusedSkill(submission, 'defaultSkillId', refusal) },
    { status: 400 },
  )
}

export function clientAction(args: Route.ClientActionArgs) {
  return interruptible(args, (submission) => ({
    intent: 'update-skill-settings',
    result: interruptedReport(submission, 'settings.submissionInterrupted'),
  }))
}

export const meta = pageTitleMeta('settings.workspaceSkills')
