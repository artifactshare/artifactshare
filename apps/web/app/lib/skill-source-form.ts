import type { TKey } from '~/i18n/messages'

export const SKILL_SOURCE_MAX = 2048

const SKILL_SOURCE_PROBLEM_KEYS = {
  'invalid-source': 'skills.publish.problem.invalidSource',
  'repository-unavailable': 'skills.publish.problem.repositoryUnavailable',
  'ref-not-found': 'skills.publish.problem.refNotFound',
  'folder-not-found': 'skills.publish.problem.folderNotFound',
  'folder-too-large': 'skills.publish.problem.folderTooLarge',
  'skill-md-missing': 'skills.publish.problem.skillMdMissing',
  'skill-md-frontmatter': 'skills.publish.problem.skillMdFrontmatter',
  'skill-md-name': 'skills.publish.problem.skillMdName',
  'skill-md-description': 'skills.publish.problem.skillMdDescription',
} as const satisfies Record<string, TKey>

export type SkillSourceProblem = keyof typeof SKILL_SOURCE_PROBLEM_KEYS

export type SkillSourceCheck =
  | {
      ok: true
      skill: {
        name: string
        description: string
        fileCount: number
        scriptCount: number
      }
      followsByDefault: boolean
      projects: { id: string; name: string }[]
    }
  | { ok: false; problem: SkillSourceProblem }
