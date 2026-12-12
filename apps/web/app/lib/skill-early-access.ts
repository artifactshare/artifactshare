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
  'cursor',
  'other',
] as const

export type EarlyAccessAiTool = (typeof EARLY_ACCESS_AI_TOOLS)[number]

export const EARLY_ACCESS_NOTE_MAX = 500

export const EARLY_ACCESS_PATH = '/skills/early-access'

export const EARLY_ACCESS_OPS_URL =
  'https://ops.artifactshare.com/skills-early-access'

type EarlyAccessField = 'workspaceId' | 'useCases' | 'aiTools' | 'note'

export type EarlyAccessFieldError = 'required' | 'invalid' | 'too-long'

export type EarlyAccessFormErrors = Partial<
  Record<EarlyAccessField, EarlyAccessFieldError>
>
