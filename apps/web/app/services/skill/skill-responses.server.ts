import type { SkillGetResponse } from '@artifactshare/contract'
import { env } from 'cloudflare:workers'
import { errorResponse } from '~/lib/api-errors'
import { isFlagOn } from '~/lib/feature-flags.server'
import { devAppPort, isProduction, shareableUrl } from '~/lib/hosts'
import { assertNever } from '~/lib/assert-never'
import type { OfficialSkillRefusal } from './skill-official.server'
import type { SkillWriteForbidden } from './skill-publish.server'
import type {
  GetSkillResult,
  ReadSkillFileResult,
  SkillRead,
} from './skill-read.server'

export async function skillsDisabledResponse(
  workspaceId: string,
): Promise<Response | null> {
  if (await isFlagOn('skills', { workspaceId })) return null
  return errorResponse(
    'feature-disabled',
    'Skills are not enabled for this workspace.',
    403,
  )
}

export function skillGetBody(
  skill: SkillRead,
  baseUrl: string,
): SkillGetResponse {
  return {
    id: skill.id,
    name: skill.name,
    description: skill.description,
    url: shareableUrl(
      new URL(baseUrl).origin,
      skill.id,
      skill.visibility,
      isProduction(env),
      devAppPort(env),
    ),
    version: {
      id: skill.version.id,
      number: skill.version.number,
      folder_sha256: skill.version.folderSha256,
      source_url: skill.version.sourceUrl,
    },
    skill_md: skill.skillMd,
    scripts_approved: skill.scriptsApproved,
    files: skill.files.map((file) => ({
      path: file.path,
      sha256: file.sha256,
      size: file.size,
      ...(file.script ? { executable: true as const } : {}),
    })),
    following: skill.following && {
      ...NOTHING_WAITS_AS_CLI_0_26_1_EXPECTS,
      rolled_back_commit: skill.following.rolledBackCommit,
      follows: skill.following.follows,
      newer_commit: skill.following.newerCommit,
    },
  }
}

const NOTHING_WAITS_AS_CLI_0_26_1_EXPECTS = {
  waiting_commit: null,
  waiting_scripts: [],
}

export const SKILL_NOT_APPROVED_MESSAGE =
  "This skill's scripts run only in the workspace that published it. Continue without the script, or ask a workspace admin to publish the skill in your workspace."

export function skillWriteForbiddenMessage(refusal: SkillWriteForbidden) {
  return `Only the skill's owner, its maintainers, and workspace admins can change this skill. Ask ${refusal.ownerName}, its owner, to add you as a maintainer.`
}

export function skillWriteForbiddenResponse(
  refusal: SkillWriteForbidden,
): Response {
  return errorResponse(
    'skill_write_forbidden',
    skillWriteForbiddenMessage(refusal),
    403,
    { details: { owner_name: refusal.ownerName } },
  )
}

export function skillReadErrorResponse(
  result: Exclude<GetSkillResult | ReadSkillFileResult, { kind: 'ok' }>,
): Response {
  switch (result.kind) {
    case 'not-found':
      return errorResponse('not-found', 'Skill not found.', 404)
    case 'file-not-found':
      return errorResponse(
        'skill-file-not-found',
        'This version of the skill has no file at that path.',
        404,
      )
    case 'not-approved':
      return errorResponse(
        'skill-not-approved',
        SKILL_NOT_APPROVED_MESSAGE,
        403,
      )
    case 'hash-mismatch':
      return errorResponse(
        'skill-file-hash-mismatch',
        'The stored file does not match the hash recorded for this version.',
        409,
      )
    case 'source-unavailable':
      return errorResponse(
        'source-unavailable',
        'Skill source is unavailable.',
        409,
      )
    default:
      return assertNever(result)
  }
}

export const OFFICIAL_SKILL_REFUSALS = {
  'self-upload-disabled': {
    code: 'self-upload-disabled',
    message:
      'Adding skills is turned off in this workspace, so the official skill cannot be added to it.',
    status: 403,
  },
  'official-failed': {
    code: 'source-unavailable',
    message:
      'The official skill could not be read from GitHub. Try again in a moment.',
    status: 409,
  },
} as const satisfies Record<
  OfficialSkillRefusal['kind'],
  { code: string; message: string; status: number }
>

export function officialSkillRefusalResponse(
  refusal: OfficialSkillRefusal,
): Response {
  const { code, message, status } = OFFICIAL_SKILL_REFUSALS[refusal.kind]
  return errorResponse(code, message, status)
}
