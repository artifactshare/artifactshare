import { parseSubmission, report } from '@conform-to/react/future'
import { data } from 'react-router'
import type { Route } from './+types/skills'
import type { TKey } from '~/i18n/messages'
import {
  mySkillFormSchema,
  NO_SKILL,
  refusedSkill,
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
import { listPlacementProjects } from '~/modules/organize'
import { createDb } from '~/services/db.server'
import {
  chainOf,
  openableSkills,
  skillDefaultsByProject,
} from '~/services/skill/skill-default-chain.server'
import { setDefaultSkill } from '~/services/skill/skill-defaults.server'
import MySkillPage, {
  type MySkillLoaderData,
} from '../+components/my-skill-page'

export default MySkillPage

async function requireSkills(workspaceId: string) {
  if (!(await isFlagOn('skills', { workspaceId })))
    throw new Response('Not found', { status: 404 })
}

export async function loader({
  context,
}: Route.LoaderArgs): Promise<MySkillLoaderData> {
  const user = requireUser(context)
  await requireSkills(user.workspaceId)
  const db = createDb()
  const viewer = { user, agent: null }
  const [choices, defaults, projects] = await Promise.all([
    openableSkills(db, viewer),
    skillDefaultsByProject(db, viewer),
    listPlacementProjects(db, user.workspaceId, user),
  ])
  const destination = (project: { id: string; name: string } | null) => {
    const found = project ? defaults.projects.get(project.id) : undefined
    const chain = chainOf(
      found ? { id: found.id, name: found.name, title: found.title } : null,
      defaults.base,
    )
    return {
      project,
      skill: chain.effective ? chain[chain.effective] : null,
      level: chain.effective,
    }
  }
  return {
    choices,
    mine: defaults.base.user,
    workspace: defaults.base.workspace,
    destinations: [
      ...projects.map((project) =>
        destination({ id: project.id, name: project.name }),
      ),
      destination(null),
    ],
  }
}

const FIELD_REFUSALS: Partial<Record<string, TKey>> = {
  'skill-not-found': 'settings.skills.notFound',
  'skill-not-in-workspace': 'settings.mySkill.error.notInWorkspace',
}

export function action(args: Route.ActionArgs) {
  return runConfirmedMutation(() => respond(args))
}

async function respond({ request, context }: Route.ActionArgs) {
  const user = requireUser(context)
  await requireSkills(user.workspaceId)
  const form = await request.formData()
  const intent = stringValue(form.get('intent')) ?? ''
  if (intent !== 'set-my-default-skill')
    return settingsFailure(intent, 'invalid')
  const submission = parseSubmission(form)
  const { error, value } = validateForm(mySkillFormSchema, submission.payload)
  if (!value)
    return data(
      { intent, result: report(submission, { error }) },
      { status: 400 },
    )
  const result = await setDefaultSkill(createDb(), user, {
    projectId: null,
    skillId: value.skillId === NO_SKILL ? null : value.skillId,
  })
  if (result.kind === 'ok')
    return data(
      { ok: true as const, intent, code: 'saved' as const },
      { status: 200 },
    )
  const refusal = FIELD_REFUSALS[result.kind]
  if (!refusal) return settingsFailure(intent, result.kind)
  return data(
    { intent, result: refusedSkill(submission, 'skillId', refusal) },
    { status: 400 },
  )
}

export function clientAction(args: Route.ClientActionArgs) {
  return interruptible(args, (submission) => ({
    intent: 'set-my-default-skill',
    result: interruptedReport(submission, 'settings.submissionInterrupted'),
  }))
}

export const meta = pageTitleMeta('settings.mySkill')
