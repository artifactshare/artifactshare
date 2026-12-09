import {
  SkillScriptKindSchema,
  SkillScriptSizeSchema,
  type SkillScriptKind,
  type SkillScriptSize,
} from '@artifactshare/contract'
import { parse } from 'yaml'
import { normalizeBundlePath } from '~/lib/static-site-bundle-paths'
import {
  PURE_SCRIPT_EXTENSIONS,
  pureScriptRuntime,
} from './skill-run-policy.server'

export const SKILL_ENTRYPOINT = '/SKILL.md'
const NAME_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/u
const NAME_MAX_CHARS = 64
const DESCRIPTION_MAX_CHARS = 1024
const SCRIPT_EXTENSIONS = /\.(?:py|mjs|js|cjs|ts|sh)$/iu
const FRONTMATTER = /^﻿?---\r?\n([\s\S]*?)\r?\n---[ \t]*(?:\r?\n|$)/u

type SkillScript = {
  path: string
  kind: SkillScriptKind
  size: SkillScriptSize
}

export type SkillManifest = {
  name: string
  description: string
  scripts: SkillScript[]
}

export type SkillManifestResult =
  | { kind: 'ok'; manifest: SkillManifest }
  | { kind: 'invalid'; path: string; problem: string }

export function parseSkillManifest(
  skillMd: string | undefined,
  paths: ReadonlySet<string>,
): SkillManifestResult {
  const invalid = (problem: string) =>
    ({ kind: 'invalid', path: SKILL_ENTRYPOINT.slice(1), problem }) as const
  if (skillMd === undefined)
    return invalid('the folder has no SKILL.md at its top level')
  const block = FRONTMATTER.exec(skillMd)?.[1]
  if (block === undefined)
    return invalid('it must start with YAML frontmatter between --- lines')
  let frontmatter: unknown
  try {
    frontmatter = parse(block)
  } catch (error) {
    return invalid(
      `its frontmatter is not valid YAML: ${(error as Error).message.split('\n')[0]}`,
    )
  }
  if (!isMapping(frontmatter))
    return invalid('its frontmatter must be a mapping of keys to values')

  const { name, description } = frontmatter
  if (typeof name !== 'string' || name.trim() === '')
    return invalid('name is missing')
  if (name.length > NAME_MAX_CHARS || !NAME_PATTERN.test(name))
    return invalid(
      `name "${name}" must be at most ${NAME_MAX_CHARS} lowercase letters, digits, and single hyphens`,
    )
  if (typeof description !== 'string' || description.trim() === '')
    return invalid('description is missing')
  if (description.length > DESCRIPTION_MAX_CHARS)
    return invalid(
      `description is longer than ${DESCRIPTION_MAX_CHARS} characters`,
    )

  const metadata = frontmatter.metadata
  const artifactshare = isMapping(metadata) ? metadata.artifactshare : undefined
  const declared = isMapping(artifactshare) ? artifactshare.scripts : undefined
  if (declared !== undefined && declared !== null && !isMapping(declared))
    return invalid(
      'metadata.artifactshare.scripts must map each script path to { kind, size }',
    )

  const scripts = new Map<string, SkillScript>()
  for (const [rawPath, entry] of Object.entries(declared ?? {})) {
    const path = normalizeBundlePath(rawPath)
    if (rawPath.split(/[\\/]/u).includes('..') || !paths.has(path))
      return invalid(
        `metadata.artifactshare.scripts declares ${rawPath}, which is not a file in the folder`,
      )
    if (!isMapping(entry))
      return invalid(
        `metadata.artifactshare.scripts.${rawPath} must be a mapping with kind and optional size`,
      )
    const kind = SkillScriptKindSchema.safeParse(entry.kind)
    if (!kind.success)
      return invalid(
        `${rawPath} has ${entry.kind === undefined ? 'no kind' : `unknown kind ${JSON.stringify(entry.kind)}`}; use pure, network, or local`,
      )
    const size = SkillScriptSizeSchema.safeParse(entry.size ?? 'lite')
    if (!size.success)
      return invalid(
        `${rawPath} has unknown size ${JSON.stringify(entry.size)}; use lite or basic`,
      )
    if (kind.data === 'pure' && !pureScriptRuntime(path))
      return invalid(
        `${rawPath} is declared pure, but the server runs a pure script only if its name ends in ${PURE_SCRIPT_EXTENSIONS}; rename it, or declare it local or network`,
      )
    scripts.set(path, { path, kind: kind.data, size: size.data })
  }
  for (const path of paths) {
    if (scripts.has(path)) continue
    if (path.startsWith('/scripts/') || SCRIPT_EXTENSIONS.test(path))
      scripts.set(path, { path, kind: 'local', size: 'lite' })
  }

  return {
    kind: 'ok',
    manifest: {
      name,
      description,
      scripts: [...scripts.values()].sort((a, b) =>
        a.path < b.path ? -1 : a.path > b.path ? 1 : 0,
      ),
    },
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
