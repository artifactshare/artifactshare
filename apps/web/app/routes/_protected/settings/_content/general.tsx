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
import { isFlagOn } from '~/lib/feature-flags.server'
import {
  updateWorkspaceSkillSettings,
  workspaceSkillChoices,
  workspaceSkillSettings,
} from '~/services/skill/workspace-skill-settings.server'
import { NO_DEFAULT_SKILL } from '../+components/general-page'

// React Router passes loaderData only to a default export declared here.
export default GeneralPage

export async function loader({
  context,
}: Route.LoaderArgs): Promise<GeneralLoaderData> {
  const user = requireUser(context)
  const db = createDb()
  const [owner, skillsOn] = await Promise.all([
    loadWorkspaceOwner(db, user.workspaceId),
    isFlagOn('skills', { workspaceId: user.workspaceId }),
  ])
  if (!skillsOn) return { owner }
  const [settings, choices] = await Promise.all([
    workspaceSkillSettings(db, user),
    workspaceSkillChoices(db, user),
  ])
  return {
    owner,
    skills: {
      choices,
      defaultSkillId: settings.defaultSkill?.id ?? null,
      followSources: settings.followSources,
    },
  }
}

const GeneralFormSchema = z.object({
  intent: z.literal('update-workspace-name'),
  workspaceName: z.string().default(''),
})

const SkillSettingsFormSchema = z.object({
  intent: z.literal('update-skill-settings'),
  defaultSkillId: z.string().default(''),
  followSources: z.enum(['on', 'off']),
})

export async function action({ request, context }: Route.ActionArgs) {
  const user = requireUser(context)
  const form = await request.formData()
  const intent = stringValue(form.get('intent')) ?? ''
  if (intent === 'update-skill-settings') {
    const skills = parseForm(form, SkillSettingsFormSchema)
    if (
      !skills ||
      !(await isFlagOn('skills', { workspaceId: user.workspaceId }))
    )
      return data({ ok: false, intent, code: 'invalid' }, { status: 400 })
    const result = await updateWorkspaceSkillSettings(createDb(), user, {
      defaultSkillId:
        skills.defaultSkillId === NO_DEFAULT_SKILL
          ? null
          : skills.defaultSkillId,
      followSources: skills.followSources === 'on',
    })
    return result.kind === 'ok'
      ? data(
          { ok: true as const, intent, code: 'skills-saved' },
          { status: 200 },
        )
      : settingsFailure(intent, result.kind)
  }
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
