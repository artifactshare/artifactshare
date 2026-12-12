import { data } from 'react-router'
import { z } from 'zod'
import type { Route } from './+types/skills'
import { isFlagOn } from '~/lib/feature-flags.server'
import { parseForm } from '~/lib/form'
import { pageTitleMeta } from '~/lib/page-title'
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
  NO_SKILL,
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

const MySkillFormSchema = z.object({
  intent: z.literal('set-my-default-skill'),
  skillId: z.string().min(1),
})

export async function action({ request, context }: Route.ActionArgs) {
  const user = requireUser(context)
  await requireSkills(user.workspaceId)
  const form = parseForm(await request.formData(), MySkillFormSchema)
  if (!form)
    return data({ ok: false as const, code: 'invalid' }, { status: 400 })
  const result = await setDefaultSkill(createDb(), user, {
    projectId: null,
    skillId: form.skillId === NO_SKILL ? null : form.skillId,
  })
  return result.kind === 'ok'
    ? data({ ok: true as const, code: 'saved' }, { status: 200 })
    : data({ ok: false as const, code: result.kind }, { status: 400 })
}

export const meta = pageTitleMeta('settings.mySkill')
