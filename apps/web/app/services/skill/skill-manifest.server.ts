import { parse } from 'yaml'

export const SKILL_ENTRYPOINT = '/SKILL.md'
const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const NAME_MAX_CHARS = 64
const NAMES_THAT_HIDE_ALL_MCP_SKILLS_IN_CLAUDE = new Set(['anthropic-skills'])
const DESCRIPTION_MAX_CHARS = 1024
const FRONTMATTER = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u

type SkillManifest = {
  name: string
  description: string
}

export type SkillUploadSource = 'folder' | 'github' | 'to' | 'follow'
export type SkillRestoreSource = 'restore' | 'rollback'
export type SkillPublishSource = SkillUploadSource | SkillRestoreSource | 'copy'

export type SkillCopyOrigin = {
  shareableId: string
  versionId: string
  name: string
  number: number
}

export type SkillVersionManifest = SkillManifest & {
  sourceUrl: string | null
} & (
    | { source: SkillUploadSource }
    | { source: SkillRestoreSource; restoredFrom: number }
    | { source: 'copy'; copiedFrom: SkillCopyOrigin }
  )

export type SkillManifestReason =
  | 'missing'
  | 'frontmatter'
  | 'name'
  | 'description'

export type SkillManifestResult =
  | { kind: 'ok'; manifest: SkillManifest }
  | {
      kind: 'invalid'
      path: string
      reason: SkillManifestReason
      problem: string
    }

export function parseSkillManifest(
  skillMd: string | undefined,
): SkillManifestResult {
  const invalid = (reason: SkillManifestReason, problem: string) =>
    ({
      kind: 'invalid',
      path: SKILL_ENTRYPOINT.slice(1),
      reason,
      problem,
    }) as const
  if (skillMd === undefined)
    return invalid('missing', 'the folder has no SKILL.md at its top level')
  const parsed = parseFrontmatter(skillMd)
  if (parsed.kind === 'invalid') return invalid('frontmatter', parsed.problem)
  const { frontmatter } = parsed

  const { name, description } = frontmatter
  if (typeof name !== 'string' || name.trim() === '')
    return invalid('name', 'name is missing')
  if (name.length > NAME_MAX_CHARS || !NAME_PATTERN.test(name))
    return invalid(
      'name',
      `name "${name}" must be at most ${NAME_MAX_CHARS} lowercase letters, digits, and single hyphens`,
    )
  if (NAMES_THAT_HIDE_ALL_MCP_SKILLS_IN_CLAUDE.has(name))
    return invalid('name', `name "${name}" is reserved; choose another name`)
  if (typeof description !== 'string' || description.trim() === '')
    return invalid('description', 'description is missing')
  if (description.length > DESCRIPTION_MAX_CHARS)
    return invalid(
      'description',
      `description is longer than ${DESCRIPTION_MAX_CHARS} characters`,
    )

  return { kind: 'ok', manifest: { name, description } }
}

type FrontmatterResult =
  | { kind: 'ok'; frontmatter: Record<string, unknown> }
  | { kind: 'invalid'; problem: string }

export function parseFrontmatter(skillMd: string): FrontmatterResult {
  const block = FRONTMATTER.exec(skillMd)?.[1]
  if (block === undefined)
    return {
      kind: 'invalid',
      problem: 'it must start with YAML frontmatter between --- lines',
    }
  let frontmatter: unknown
  try {
    frontmatter = parse(block)
  } catch (error) {
    return {
      kind: 'invalid',
      problem: `its frontmatter is not valid YAML: ${(error as Error).message.split('\n')[0]}`,
    }
  }
  return isMapping(frontmatter)
    ? { kind: 'ok', frontmatter }
    : {
        kind: 'invalid',
        problem: 'its frontmatter must be a mapping of keys to values',
      }
}

function isMapping(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

export function skillFileMimeType(body: ArrayBuffer): string {
  try {
    new TextDecoder('utf-8', { fatal: true }).decode(body)
    return 'text/plain; charset=utf-8'
  } catch {
    return 'application/octet-stream'
  }
}
