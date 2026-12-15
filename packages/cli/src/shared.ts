import { UPDATE_OPTION_KEYS } from './constants.js'
import type { CliError, CliOptions } from './types.js'
import { cliError, validationError } from './errors.js'

export function arrayOption(value: string | string[] | undefined): string[] {
  if (value === undefined) return []
  return Array.isArray(value) ? value : [value]
}

export function unsupportedUpdateOption(options: CliOptions): string | null {
  for (const key of Object.keys(options)) {
    if (!UPDATE_OPTION_KEYS.has(key)) return kebabCase(key)
  }
  return null
}

export function resolveArtifactId(input: string): string | null {
  const trimmed = input.trim()
  if (/^[A-Za-z0-9]+$/.test(trimmed)) return trimmed
  let url
  try {
    url = new URL(trimmed)
  } catch {
    return null
  }

  const contentHostMatch = url.hostname.match(
    /^[al]-([a-z0-9]{10})--v-((?:[a-f0-9]{2})+)\.(?:artifactshareusercontent\.com|usercontent\.localhost)$/,
  )
  const artifactId = contentHostMatch?.[1]
  const encodedVersion = contentHostMatch?.[2]
  if (artifactId && encodedVersion && url.hostname.indexOf('.') <= 63) {
    try {
      const bytes = Uint8Array.from(encodedVersion.match(/../g)!, (byte) =>
        Number.parseInt(byte, 16),
      )
      const version = new TextDecoder('utf-8', { fatal: true }).decode(bytes)
      if (version && Buffer.from(version).toString('hex') === encodedVersion)
        return artifactId
    } catch {
      return null
    }
  }

  const linkHostMatch = url.hostname.match(
    /^([A-Za-z0-9]{10})(?:--v-[a-f0-9]+)?\.artifactshare\.link$/,
  )
  if (linkHostMatch?.[1]) return linkHostMatch[1]

  const sandboxMatch = url.hostname.match(
    /^([A-Za-z0-9]+)(?:--v-[a-f0-9]+)?\.sandbox\./,
  )
  if (sandboxMatch?.[1]) return sandboxMatch[1]

  const shareMatch = url.pathname.match(/^\/a\/([A-Za-z0-9]+)(?:\.data)?\/?$/)
  if (shareMatch?.[1]) return shareMatch[1]

  return null
}

export function resolveSkillId(input: string): string | null {
  const id = resolveArtifactId(input)
  if (id) return id
  let url
  try {
    url = new URL(input.trim())
  } catch {
    return null
  }
  return (
    url.pathname.match(/^\/skills\/([a-z0-9]{10})(?:\/files\/.+)?\/?$/)?.[1] ??
    null
  )
}

const TARGET_COMMAND_LABELS = {
  append: 'Append',
  update: 'Update',
  open: 'Open',
  'artifacts get': 'Artifacts get',
  'artifacts versions': 'Artifacts versions',
  download: 'Download',
  'comments list': 'Comments list',
  'comments post': 'Comments post',
  'comments edit': 'Comments edit',
  'comments resolve': 'Comments resolve',
  'comments reopen': 'Comments reopen',
  'comments delete': 'Comments delete',
  move: 'Move',
  edit: 'Edit',
  delete: 'Delete',
  'skill publish': 'Skill publish',
  'skill get': 'Skill get',
  'skill file': 'Skill file',
  'skill path': 'Skill path',
  'skill default': 'Skill default',
  'skill show': 'Skill show',
  'skill maintainers': 'Skill maintainers',
  'skill transfer': 'Skill transfer',
  'skill restore': 'Skill restore',
  'skill copy': 'Skill copy',
} as const

export function targetResolutionError(
  input: string,
  command: keyof typeof TARGET_COMMAND_LABELS,
  target: 'artifact' | 'skill' = command.startsWith('skill ')
    ? 'skill'
    : 'artifact',
): CliError {
  const skill = target === 'skill'
  const why = skill
    ? `${TARGET_COMMAND_LABELS[command]} only accepts a skill ID or its /skills/<id> URL.`
    : `${TARGET_COMMAND_LABELS[command]} only accepts an artifact ID, share URL, or sandbox URL.`
  return cliError({
    code: 'target_not_found',
    message: skill
      ? 'Skill target could not be resolved.'
      : 'Artifact target could not be resolved.',
    why,
    hint: skill
      ? 'Retry with the id or url that skill list returns. If you only have a name, run skill list first.'
      : 'Retry with an artifact ID, /a/<id> share URL, artifactshare.link viewer URL, artifactshareusercontent.com execution URL, or legacy sandbox URL. If you only have a title, resolve it to an ID first.',
    agentRecoverable: true,
    requiresHuman: false,
    recovery: { kind: 'change_input' },
    details: { input },
  })
}

export function parseArtifactTarget(
  input: string | undefined,
  command: keyof typeof TARGET_COMMAND_LABELS,
  missingHint: string,
): { artifactId: string; error?: never } | { error: CliError } {
  if (!input) {
    return { error: validationError('Artifact is required.', missingHint) }
  }
  const artifactId = resolveArtifactId(input)
  if (!artifactId) return { error: targetResolutionError(input, command) }
  return { artifactId }
}

export function camelCase(value: string): string {
  return value.replace(/-([a-z])/g, (_: string, char: string) =>
    char.toUpperCase(),
  )
}

function kebabCase(value: string): string {
  return value.replace(/[A-Z]/g, (char) => `-${char.toLowerCase()}`)
}
