import {
  ArtifactIdSchema,
  SkillRestoreRequestSchema,
  SkillRestoreResponseSchema,
} from '@artifactshare/contract'
import { env } from 'cloudflare:workers'
import {
  errorResponse,
  methodNotAllowed,
  selfUploadDisabledResponse,
} from '~/lib/api-errors'
import { assertNever } from '~/lib/assert-never'
import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import { devAppPort, isProduction, shareableUrl } from '~/lib/hosts'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import { ctxContext, getCliAuthority, requireUser } from '~/middleware/context'
import { withDb } from '~/services/db.server'
import { restoreSkillVersion } from '~/services/skill/skill-restore.server'
import {
  skillReadErrorResponse,
  skillsDisabledResponse,
  skillWriteForbiddenResponse,
} from '~/services/skill/skill-responses.server'
import { staticSiteBundleResponse } from '~/services/static-site/static-site-upload-response.server'
import type { Route } from './+types/api.cli.skills.$id.restore'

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
  const input = SkillRestoreRequestSchema.safeParse(
    await request.json().catch(() => null),
  )
  if (!input.success)
    return errorResponse(
      'invalid-request',
      'Send { version: <version number> }.',
      400,
    )
  const ctx = context.get(ctxContext)
  const result = await withDb((db) =>
    restoreSkillVersion(db, user, {
      skillId: id.data,
      number: input.data.version,
      waitUntil: (promise) => ctx.waitUntil(promise),
    }),
  )
  switch (result.kind) {
    case 'ok':
      return Response.json(
        SkillRestoreResponseSchema.parse({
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
          restored_from: result.restoredFrom,
          changed: result.changed,
          source: result.source,
          stopped_following: result.stoppedFollowing,
        }),
      )
    case 'not-found':
    case 'not-a-skill':
      return skillReadErrorResponse({ kind: 'not-found' })
    case 'version-not-found':
      return errorResponse(
        'skill_version_not_found',
        `This skill has no version ${input.data.version}. Run skill get <skill> --json to see its current version; versions removed by version retention cannot be restored.`,
        404,
      )
    case 'skill-write-forbidden':
      return skillWriteForbiddenResponse(result)
    case 'self-upload-disabled':
      return selfUploadDisabledResponse()
    case 'bot-artifact-grant-unsupported':
    case 'contributor-limit-exceeded':
    case 'duplicate-path':
    case 'file-too-large':
    case 'id-exhausted':
    case 'invalid-container':
    case 'invalid-path':
    case 'key-conflict':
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
