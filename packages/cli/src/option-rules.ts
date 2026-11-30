import type { CliCommand } from './types.js'

export type OptionRule = {
  emptyValue?: 'kept' | 'dropped'
  blankValue?: { message: string; hint: string }
}

export const OPTION_RULES: Partial<
  Record<CliCommand, Record<string, OptionRule>>
> = {
  edit: { title: { emptyValue: 'kept' } },
  'projects create': { description: { emptyValue: 'dropped' } },
  'projects edit': { description: { emptyValue: 'kept' } },
  'artifacts get': {
    version: {
      blankValue: {
        message: '--version must not be empty.',
        hint: 'Pass --version <version-id> or omit it for current content.',
      },
    },
  },
}

export const REFUSED_OPTION_HINTS: Partial<
  Record<CliCommand, Record<string, string>>
> = {
  'profiles import-token': {
    '--token':
      'Pipe the token on standard input so it does not appear in process arguments.',
  },
}

export function optionRule(
  command: CliCommand | undefined,
  name: string,
): OptionRule {
  return (command && OPTION_RULES[command]?.[name]) || {}
}
