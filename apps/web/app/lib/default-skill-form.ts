import { report, type Submission } from '@conform-to/react/future'
import { z } from 'zod'
import type { TKey } from '~/i18n/messages'

export const NO_SKILL = 'none'

const choose = { error: 'settings.skills.required' satisfies TKey }
const skillChoice = z.string(choose).min(1, choose)

export const mySkillFormSchema = z.object({ skillId: skillChoice })

export const workspaceSkillsFormSchema = z.object({
  defaultSkillId: skillChoice,
  followSources: z.enum(['on', 'off'], {
    error: 'settings.skills.failed' satisfies TKey,
  }),
})

export function refusedSkill(
  submission: Submission,
  name: string,
  message: TKey,
) {
  return report<TKey[]>(submission, {
    error: { fieldErrors: { [name]: [message] } },
    targetValue: { ...submission.payload, [name]: '' },
  })
}
