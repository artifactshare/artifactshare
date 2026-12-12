import { z } from 'zod'
import type { TKey } from '~/i18n/messages'

export const NO_SKILL = 'none'

const choose = { error: 'settings.skills.required' satisfies TKey }

export const mySkillFormSchema = z.object({
  skillId: z.string(choose).min(1, choose),
})
