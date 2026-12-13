import {
  ArtifactIdSchema,
  SkillCopyRequestSchema,
  SkillCopyResponseSchema,
} from '@artifactshare/contract'
import { env } from 'cloudflare:workers'
import {
  errorResponse,
  keyConflictResponse,
  methodNotAllowed,
  selfUploadDisabledResponse,
} from '~/lib/api-errors'
import { assertNever } from '~/lib/assert-never'
import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import { devAppPort, isProduction, shareableUrl } from '~/lib/hosts'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { getCliAuthority, requireUser } from '~/middleware/context'
import { withDb } from '~/services/db.server'
import { copySkill } from '~/services/skill/skill-copy.server'
import {
  skillReadErrorResponse,
  skillsDisabledResponse,
} from '~/services/skill/skill-responses.server'
import { staticSiteBundleResponse } from '~/services/static-site/static-site-upload-response.server'
import type { Route } from './+types/api.cli.skills.$id.copy'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function action({ request, context, params }: Route.ActionArgs) {
  if (request.method !== 'POST') return methodNotAllowed()
  const user = requireUser(context)
  const disabled = await skillsDisabledResponse(user.workspaceId)
  if (disabled) return disabled
  const authority = getCliAuthority(context)
  if (authority !== null && authority.kind !== 'unrestricted')
    return cliScopeDeniedResponse()
  const id = ArtifactIdSchema.safeParse(params.id)
  if (!id.success) return skillReadErrorResponse({ kind: 'not-found' })
  const input = SkillCopyRequestSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!input.success)
    return errorResponse(
      'invalid-request',
      'Send {} to copy into your own space, or { project_id: "<project ID>" }.',
      400,
    )
  const result = await withDb((db) =>
    copySkill(db, user, {
      skillId: id.data,
      containerId: input.data.project_id ?? null,
    }),
  )
  switch (result.kind) {
    case 'ok':
      return Response.json(
        SkillCopyResponseSchema.parse({
          id: result.id,
          name: result.name,
          url: shareableUrl(
            new URL(request.url).origin,
            result.id,
            result.visibility,
            isProduction(env),
            devAppPort(env),
          ),
          visibility: result.visibility,
          version_id: result.versionId,
          version_number: result.number,
          folder_sha256: result.folderSha256,
          created: result.created,
          copied_from: {
            id: result.copiedFrom.id,
            name: result.copiedFrom.name,
            version_number: result.copiedFrom.number,
          },
        }),
      )
    case 'not-found':
      return skillReadErrorResponse({ kind: 'not-found' })
    case 'not-in-workspace':
      return errorResponse(
        'skill-not-in-workspace',
        'You can copy only a skill of your own workspace.',
        400,
      )
    case 'name-taken':
      return errorResponse(
        'skill_name_taken',
        `You already have a skill named "${result.skill.name}" there, and a copy needs its own name. Open or delete yours, or copy into a project with --project.`,
        409,
        { details: { skill: result.skill } },
      )
    case 'key-target-moved':
      return errorResponse(
        'key-target-moved',
        'The skill with this name moved to another destination.',
        409,
      )
    case 'key-kind-mismatch':
      return errorResponse(
        'key-kind-mismatch',
        'An artifact that is not a skill already uses this name as its key.',
        409,
      )
    case 'key-conflict':
      return keyConflictResponse()
    case 'self-upload-disabled':
      return selfUploadDisabledResponse()
    case 'bot-artifact-grant-unsupported':
    case 'contributor-limit-exceeded':
    case 'duplicate-path':
    case 'file-too-large':
    case 'id-exhausted':
    case 'invalid-container':
    case 'invalid-path':
    case 'link-expiry-invalid':
    case 'link-publish-rate-limited':
    case 'link-sharing-disabled':
    case 'missing-entrypoint':
    case 'path-too-deep':
    case 'path-too-long':
    case 'quota-exceeded':
    case 'storage-failed':
    case 'too-large':
    case 'too-many-files':
    case 'too-many-grants':
    case 'unsupported-type':
    case 'validation-failed':
    case 'version-conflict':
    case 'workspace-access-revoked':
    case 'workspace-missing':
    case 'workspace-unavailable':
      return staticSiteBundleResponse(request, result)
    default:
      return assertNever(result)
  }
}
