import type { SubmissionResult } from '@conform-to/react/future'
import { z } from 'zod'
import type { TKey } from '~/i18n/messages'
import { isGitHubFileUrl, parseGitHubFolder } from './github-folder'

export const SKILL_PUBLISH_INTENT = 'publish-skill-source'
export const SKILL_SOURCE_MAX = 2048

export const SKILL_SOURCE_PROBLEM_KEYS = {
  'invalid-source': 'skills.publish.problem.invalidSource',
  'repository-unavailable': 'skills.publish.problem.repositoryUnavailable',
  'github-app-unavailable': 'skills.publish.problem.githubAppUnavailable',
  'github-unreachable': 'skills.publish.problem.githubUnreachable',
  'ref-not-found': 'skills.publish.problem.refNotFound',
  'folder-not-found': 'skills.publish.problem.folderNotFound',
  'folder-too-large': 'skills.publish.problem.folderTooLarge',
  'skill-md-missing': 'skills.publish.problem.skillMdMissing',
  'skill-md-frontmatter': 'skills.publish.problem.skillMdFrontmatter',
  'skill-md-name': 'skills.publish.problem.skillMdName',
  'skill-md-description': 'skills.publish.problem.skillMdDescription',
} as const satisfies Record<string, TKey>

export type SkillSourceProblem = keyof typeof SKILL_SOURCE_PROBLEM_KEYS

export function isSkillSourceProblem(kind: string): kind is SkillSourceProblem {
  return Object.hasOwn(SKILL_SOURCE_PROBLEM_KEYS, kind)
}

const FOLLOW_PROBLEMS = [
  'github-unreachable',
  'repository-unavailable',
  'github-app-unavailable',
  'ref-not-found',
  'folder-not-found',
  'folder-too-large',
  'invalid-skill',
  'follower-lost-access',
  'publish-failed',
  'check-failed',
  'rolled-back',
] as const

export type FollowProblem = (typeof FOLLOW_PROBLEMS)[number]

export function parseFollowProblem(text: string | null): FollowProblem | null {
  if (text === null) return null
  return FOLLOW_PROBLEMS.find((problem) => problem === text) ?? 'check-failed'
}

export const SKILL_ONLY_ME_PLACE = ''

export type SkillPlace =
  | { kind: 'only-me' }
  | { kind: 'project'; id: string; name: string }
  | { kind: 'elsewhere' }

export type SkillSourceName = {
  repository: string
  path: string
  ref: string | null
  commit: boolean
}

export type SkillPostBlock = 'key-kind-mismatch' | 'key-target-moved'

export type SkillAtPlace = {
  own: {
    id: string
    version: number
    updatedAt: string
    sameFiles: boolean
    source: SkillSourceName | null
    sourceChanges: boolean
    follows: boolean | null
  } | null
  moved: { id: string; to: SkillPlace } | null
  blocked: SkillPostBlock | null
  separate: { id: string; ownerName: string | null; mine: boolean }[]
}

export type SkillSourceCheck =
  | {
      ok: true
      skill: {
        name: string
        description: string
        fileCount: number
        scriptCount: number
        source: SkillSourceName
      }
      followsByDefault: boolean
      projects: { id: string; name: string }[]
      existing: Record<string, SkillAtPlace>
    }
  | { ok: false; problem: SkillSourceProblem }

export type SkillSourceCheckFailure = 'offline' | 'signed-out' | 'unavailable'

export async function readSkillSourceCheck(
  source: string,
): Promise<SkillSourceCheck | SkillSourceCheckFailure> {
  const response = await fetch(
    `/api/skills/source-check?${new URLSearchParams({ source })}`,
  ).catch(() => null)
  if (!response) return 'offline'
  if (response.status === 401) return 'signed-out'
  if (!response.ok) return 'unavailable'
  return response.json().then(
    (answer) => answer as SkillSourceCheck,
    () => 'offline' as const,
  )
}

export type SkillRepositorySuggestions = { repositories: string[] }

export async function readRepositorySuggestions(): Promise<string[]> {
  const response = await fetch('/api/skills/github-repositories').catch(
    () => null,
  )
  if (!response?.ok) return []
  return response.json().then(
    (answer) => (answer as SkillRepositorySuggestions).repositories,
    () => [],
  )
}

const SOURCE_REQUIRED = 'skills.publish.github.required' satisfies TKey

function sourceRefusal(input: string): TKey {
  if (input.trim() === '') return SOURCE_REQUIRED
  if (isGitHubFileUrl(input)) return 'skills.publish.problem.notSkillFile'
  return SKILL_SOURCE_PROBLEM_KEYS['invalid-source']
}

export const skillSourceFormSchema = z.object({
  source: z.string({ error: SOURCE_REQUIRED }).transform((input, ctx) => {
    const folder =
      input.length > SKILL_SOURCE_MAX ? null : parseGitHubFolder(input)
    if (folder) return folder.source
    ctx.issues.push({ code: 'custom', input, message: sourceRefusal(input) })
    return z.NEVER
  }),
  follow: z.enum(['follow', 'pin']).optional(),
  projectId: z.string().default(''),
})

export type SkillPublishRefusal =
  | 'self-upload-disabled'
  | SkillPostBlock
  | 'failed'
  | 'submission-interrupted'

export type SkillPublishReply =
  | { intent: 'publish'; result: SubmissionResult<TKey[]> }
  | { ok: false; code: SkillPublishRefusal; intent: string }

export type SkillPosted =
  | { kind: 'created' }
  | { kind: 'version'; number: number }
  | { kind: 'source' }
  | { kind: 'same' }
