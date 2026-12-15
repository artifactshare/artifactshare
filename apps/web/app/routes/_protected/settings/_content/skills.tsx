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
import { ctxContext, requireUser } from '~/middleware/context'
import { listPlacementProjects } from '~/modules/organize'
import { createDb } from '~/services/db.server'
import { skillCatalog } from '~/services/skill/skill-catalog.server'
import {
  chainOf,
  skillDefaultsByProject,
} from '~/services/skill/skill-default-chain.server'
import { setDefaultSkill } from '~/services/skill/skill-defaults.server'
import {
  markOfficial,
  officialIdsOf,
  officialSkillsOf,
  outlastRequest,
  resolveSkillId,
} from '~/services/skill/skill-official.server'
import { skillStarter } from '~/lib/skill-starters'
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
  const [catalog, defaults, projects] = await Promise.all([
    skillCatalog(db, viewer),
    skillDefaultsByProject(db, viewer),
    listPlacementProjects(db, user.workspaceId, user),
  ])
  const officialIds = officialIdsOf(catalog.skills)
  const destination = (project: { id: string; name: string } | null) => {
    const found = project ? defaults.projects.get(project.id) : undefined
    const chain = chainOf(
      found ? { id: found.id, name: found.name, title: found.title } : null,
      defaults.base,
    )
    return {
      project,
      skill: chain.effective
        ? markOfficial(chain[chain.effective], officialIds)
        : null,
      level: chain.effective,
    }
  }
  const { officials, others } = officialSkillsOf(catalog)
  const selected = officials.find((official) => official.myDefault)
  return {
    choices: others.map(({ id, name, title }) => ({ id, name, title })),
    officials: officials.map(({ starter: id, instance }) => {
      const starter = skillStarter(id)
      return {
        value: starter.id,
        title: starter.title,
        description: starter.description,
        canChoose: instance !== null || user.selfUploadEnabled === true,
        added: instance !== null,
      }
    }),
    selected: selected
      ? selected.starter
      : (defaults.base.user?.id ?? NO_SKILL),
    workspace: markOfficial(defaults.base.workspace, officialIds),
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
  'self-upload-disabled': 'settings.mySkill.error.officialNotAllowed',
  'official-failed': 'settings.mySkill.error.officialFailed',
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
  const db = createDb()
  const waitUntil = (promise: Promise<unknown>) =>
    context.get(ctxContext).waitUntil(promise)
  const choose = async () => {
    const resolved =
      value.skillId === NO_SKILL
        ? null
        : await resolveSkillId(db, user, value.skillId, waitUntil)
    return resolved && resolved.kind !== 'ok'
      ? resolved
      : await setDefaultSkill(db, user, {
          projectId: null,
          skillId: resolved?.id ?? null,
        })
  }
  const result = await outlastRequest(choose(), waitUntil)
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
