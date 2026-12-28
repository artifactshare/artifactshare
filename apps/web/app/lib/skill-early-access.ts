import { z } from 'zod'
import type { TKey } from '~/i18n/messages'

export const EARLY_ACCESS_USE_CASES = [
  'tech-docs',
  'reports',
  'proposals',
  'design',
  'minutes',
  'other',
] as const

export type EarlyAccessUseCase = (typeof EARLY_ACCESS_USE_CASES)[number]

export const EARLY_ACCESS_AI_TOOLS = [
  'claude',
  'chatgpt',
  'claude-code',
  'codex',
  'antigravity',
  'cursor',
  'other',
] as const

export type EarlyAccessAiTool = (typeof EARLY_ACCESS_AI_TOOLS)[number]

export const EARLY_ACCESS_NOTE_MAX = 500

export const EARLY_ACCESS_PATH = '/skills/early-access'
export const SKILLS_START_PATH = '/skills/start'

export const EARLY_ACCESS_OPS_URL =
  'https://ops.artifactshare.com/skills-early-access'

function choicesFrom<T extends string>(catalog: readonly T[]) {
  const known = new Set<string>(catalog)
  return z
    .array(z.string())
    .min(1, { error: 'skillsEarlyAccess.error.required' satisfies TKey })
    .refine((values) => values.every((value) => known.has(value)), {
      error: 'skillsEarlyAccess.error.invalid' satisfies TKey,
    })
    .transform((values) => {
      const chosen = new Set(values)
      return catalog.filter((choice) => chosen.has(choice))
    })
}

const workspaceRequired = {
  error: 'skillsEarlyAccess.error.workspace' satisfies TKey,
}

export const earlyAccessFormSchema = z.object({
  workspaceId: z.string(workspaceRequired).trim().min(1, workspaceRequired),
  useCases: choicesFrom(EARLY_ACCESS_USE_CASES),
  aiTools: choicesFrom(EARLY_ACCESS_AI_TOOLS),
  note: z
    .string()
    .trim()
    .refine((note) => [...note].length <= EARLY_ACCESS_NOTE_MAX, {
      error: 'skillsEarlyAccess.error.noteTooLong' satisfies TKey,
    })
    .optional()
    .transform((note) => note || null),
})

export type EarlyAccessForm = z.output<typeof earlyAccessFormSchema>
