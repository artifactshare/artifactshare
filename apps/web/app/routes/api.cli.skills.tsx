import {
  SkillPublishFormSchema,
  SkillPublishResponseSchema,
} from '@artifactshare/contract'
import { parseFormData } from '@remix-run/form-data-parser'
import { env } from 'cloudflare:workers'
import {
  errorResponse,
  keyConflictResponse,
  refusalResponse,
  selfUploadDisabledResponse,
} from '~/lib/api-errors'
import { assertNever } from '~/lib/assert-never'
import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import { isFlagOn } from '~/lib/feature-flags.server'
import { devAppPort, isProduction, shareableUrl } from '~/lib/hosts'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { ctxContext, getCliAuthority, requireUser } from '~/middleware/context'
import { createDb } from '~/services/db.server'
import {
  publishSkill,
  type PublishSkillResult,
} from '~/services/skill/skill-publish.server'
import {
  STATIC_SITE_MULTIPART_LIMITS,
  staticSiteBundleResponse,
  staticSiteParseErrorResponse,
} from '~/services/static-site/static-site-upload-response.server'
import type { Route } from './+types/api.cli.skills'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function action({ request, context }: Route.ActionArgs) {
  const user = requireUser(context)
  if (!(await isFlagOn('skills', { workspaceId: user.workspaceId })))
    return errorResponse(
      'feature-disabled',
      'Skills are not enabled for this workspace.',
      403,
    )
  const authority = getCliAuthority(context)
  if (authority !== null && authority.kind !== 'unrestricted')
    return cliScopeDeniedResponse()

  let form: FormData
  try {
    form = await parseFormData(request, STATIC_SITE_MULTIPART_LIMITS)
  } catch (error) {
    const response = staticSiteParseErrorResponse(error)
    if (response) return response
    throw error
  }
  const fields = SkillPublishFormSchema.safeParse({
    container_id: form.get('container_id') ?? undefined,
    skill_id: form.get('skill_id') ?? undefined,
  })
  if (!fields.success)
    return errorResponse('invalid-form-data', 'Invalid upload form data.', 400)

  const ctx = context.get(ctxContext)
  const result = await publishSkill(createDb(), user, {
    files: form.getAll('file').filter((value) => value instanceof File),
    containerId: fields.data.container_id ?? null,
    skillId: fields.data.skill_id ?? null,
    waitUntil: (promise) => ctx.waitUntil(promise),
  })
  return skillPublishResponse(request, result)
}

function skillPublishResponse(
  request: Request,
  result: PublishSkillResult,
): Response {
  switch (result.kind) {
    case 'ok':
      return Response.json(
        SkillPublishResponseSchema.parse({
          id: result.id,
          name: result.name,
          url: shareableUrl(
            new URL(request.url).origin,
            result.id,
            result.visibility,
            isProduction(env),
            devAppPort(env),
          ),
          version_id: result.versionId,
          version_number: result.number,
          folder_sha256: result.folderSha256,
          visibility: result.visibility,
          created: result.created,
        }),
      )
    case 'invalid-skill':
      return errorResponse(
        'invalid-skill',
        `${result.path}: ${result.problem}`,
        400,
        { details: { path: result.path, problem: result.problem } },
      )
    case 'self-upload-disabled':
      return selfUploadDisabledResponse()
    case 'missing-file':
      return errorResponse('missing-file', 'The skill folder is empty.', 400)
    case 'not-a-skill':
      return errorResponse(
        'copy-forbidden',
        'The target artifact is not a skill.',
        403,
      )
    case 'not-found':
      return refusalResponse('artifact-not-found')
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
    case 'validation-failed':
    case 'too-many-files':
    case 'too-large':
    case 'file-too-large':
    case 'missing-entrypoint':
    case 'invalid-path':
    case 'path-too-long':
    case 'path-too-deep':
    case 'duplicate-path':
    case 'unsupported-type':
    case 'quota-exceeded':
    case 'version-conflict':
    case 'workspace-access-revoked':
    case 'contributor-limit-exceeded':
    case 'storage-failed':
    case 'workspace-missing':
    case 'workspace-unavailable':
    case 'invalid-container':
    case 'too-many-grants':
    case 'bot-artifact-grant-unsupported':
    case 'id-exhausted':
    case 'link-sharing-disabled':
    case 'link-publish-rate-limited':
    case 'link-expiry-invalid':
      return staticSiteBundleResponse(request, result)
    default:
      return assertNever(result)
  }
}
