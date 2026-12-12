import { data } from 'react-router'
import { z } from 'zod'
import type { Route } from './+types/workspace-skills'
import { isFlagOn } from '~/lib/feature-flags.server'
import { parseForm } from '~/lib/form'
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
import WorkspaceSkillsPage, {
  NO_DEFAULT_SKILL,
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
  return {
    choices,
    defaultSkillId: settings.defaultSkill?.id ?? null,
    followSources: settings.followSources,
    fallbackCount,
  }
}

const SkillSettingsFormSchema = z.object({
  intent: z.literal('update-skill-settings'),
  defaultSkillId: z.string().default(''),
  followSources: z.enum(['on', 'off']),
})

export async function action({ request, context }: Route.ActionArgs) {
  const user = requireUser(context)
  await requireSkills(user.workspaceId)
  const skills = parseForm(await request.formData(), SkillSettingsFormSchema)
  if (!skills)
    return data(
      { ok: false, intent: 'update-skill-settings', code: 'invalid' },
      { status: 400 },
    )
  const result = await updateWorkspaceSkillSettings(createDb(), user, {
    defaultSkillId:
      skills.defaultSkillId === NO_DEFAULT_SKILL ? null : skills.defaultSkillId,
    followSources: skills.followSources === 'on',
  })
  return result.kind === 'ok'
    ? data(
        { ok: true as const, intent: skills.intent, code: 'skills-saved' },
        { status: 200 },
      )
    : settingsFailure(skills.intent, result.kind)
}

export const meta = pageTitleMeta('settings.workspaceSkills')
