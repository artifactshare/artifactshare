import { missingImagesField } from '~/lib/image-parts'
import {
  ArtifactAppendRequestSchema,
  ArtifactAppendResponseSchema,
  ArtifactIdParamsSchema,
} from '@artifactshare/contract'
import { env } from 'cloudflare:workers'
import {
  errorResponse,
  selfUploadDisabledResponse,
  refusalResponse,
  methodNotAllowed,
} from '~/lib/api-errors'
import { createVersionFailureResponse } from '~/services/create-version-response.server'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import {
  ctxContext,
  getActor,
  getCliAuthority,
  requireUser,
} from '~/middleware/context'
import { publish } from '~/modules/publish'
import { isProduction, shareableUrl, devAppPort } from '~/lib/hosts'
import { withDb } from '~/services/db.server'
import {
  cliSkillWriter,
  recordSkillCheck,
} from '~/services/skill/skill-check.server'
import type { Route } from './+types/api.cli.artifacts.$id.append'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function action({ request, context, params }: Route.ActionArgs) {
  if (request.method !== 'POST') return methodNotAllowed()
  const user = requireUser(context)
  const parsedParams = ArtifactIdParamsSchema.safeParse(params)
  if (!parsedParams.success) {
    return refusalResponse('artifact-not-found')
  }
  const { id } = parsedParams.data
  const actor = getActor(context)
  if (!actor) {
    return errorResponse(
      'forbidden',
      'CLI agent scope does not allow this update.',
      403,
    )
  }
  const ctx = context.get(ctxContext)
  const result = await publish({
    actor,
    target: { kind: 'append', artifactId: id },
    content: {
      kind: 'append',
      content: async () => {
        const body = await request.json().catch(() => null)
        const parsedBody = ArtifactAppendRequestSchema.safeParse(body)
        return parsedBody.success ? parsedBody.data.content : null
      },
    },
    waitUntil: (promise) => ctx.waitUntil(promise),
  })
  if (result.kind === 'invalid-append-content')
    return errorResponse(
      'validation_failed',
      'Non-empty UTF-8 content is required.',
      400,
    )
  if (result.kind === 'append-hidden')
    return errorResponse(
      'validation_failed',
      `${result.message} Fix the source and replace it with update, then append.`,
      400,
    )
  if (result.kind === 'ok') {
    const skillCheck = await withDb((db) =>
      recordSkillCheck(
        db,
        cliSkillWriter(user, getCliAuthority(context), request),
        {
          artifactId: id,
          versionId: result.versionId,
        },
      ),
    )
    return Response.json(
      ArtifactAppendResponseSchema.parse({
        id,
        versionId: result.versionId,
        shareUrl: shareableUrl(
          new URL(request.url).origin,
          id,
          result.visibility,
          isProduction(env),
          devAppPort(env),
        ),
        artifactKind: result.artifactKind,
        ...missingImagesField(result.missingImages),
        ...(skillCheck ? { skill_check: skillCheck } : {}),
      }),
    )
  }
  if (result.kind === 'version-conflict')
    return errorResponse(
      'version_conflict',
      `The artifact changed before append. Current version: ${result.currentVersionId ?? 'unknown'}.`,
      409,
      { details: { current_version_id: result.currentVersionId } },
    )
  if (result.kind === 'forbidden') {
    return errorResponse(
      'forbidden',
      'CLI agent scope does not allow this update.',
      403,
    )
  }
  if (result.kind === 'self-upload-disabled')
    return selfUploadDisabledResponse()
  return createVersionFailureResponse(result, () =>
    errorResponse(
      'copy-forbidden',
      'Static sites are not supported; append only works for a single Markdown or HTML artifact. Use update to replace the full source.',
      403,
    ),
  )
}
