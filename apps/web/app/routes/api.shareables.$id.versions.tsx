import { imageParts, missingImagesField } from '~/lib/image-parts'
import { cliAgentAuthority } from '~/lib/cli-authority-policy'
import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import {
  ArtifactIdParamsSchema,
  ArtifactVersionLookupResponseSchema,
  ArtifactVersionUpdateFormSchema,
  ArtifactVersionUpdateQuerySchema,
  ArtifactVersionUpdateResponseSchema,
} from '@artifactshare/contract'
import { env } from 'cloudflare:workers'
import {
  errorResponse,
  selfUploadDisabledResponse,
  refusalResponse,
} from '~/lib/api-errors'
import { createVersionFailureResponse } from '~/services/create-version-response.server'
import { runStaticSiteVersionUpload } from '~/services/static-site/static-site-version-upload.server'
import { checkUploadAccess } from '~/services/upload/upload-access.server'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import {
  ctxContext,
  getActor,
  getCliAuthority,
  requireUser,
} from '~/middleware/context'
import { openShareable, shareableVisibility } from '~/modules/access'
import { createDb } from '~/services/db.server'
import { publish } from '~/modules/publish'
import { isProduction, shareableUrl, devAppPort } from '~/lib/hosts'
import {
  cliSkillWriter,
  recordSkillCheck,
} from '~/services/skill/skill-check.server'
import type { SkillReader } from '~/services/skill/skill-read.server'
import type { Kysely } from 'kysely'
import type { DB } from '~/types/db'
import type { Route } from './+types/api.shareables.$id.versions'

export const middleware = [requireUserApiWithBearerMiddleware]

export async function loader({ context, params }: Route.LoaderArgs) {
  const user = requireUser(context)
  const parsedParams = ArtifactIdParamsSchema.safeParse(params)
  if (!parsedParams.success) {
    return refusalResponse('artifact-not-found')
  }
  const { id } = parsedParams.data
  const db = createDb()
  const opened = await openShareable(
    db,
    { shareableId: id, viewerUserId: user.id, now: new Date().toISOString() },
    (shareable) =>
      shareable
        .leftJoin('versions', 'versions.id', 'shareables.current_version_id')
        .select(['shareables.current_version_id', 'versions.r2_key']),
  )
  if (opened.kind !== 'open' || !opened.shareable.r2_key) {
    return refusalResponse('artifact-not-found')
  }
  const shareable = opened.shareable

  return Response.json(
    ArtifactVersionLookupResponseSchema.parse({
      id,
      currentVersionId: shareable.current_version_id,
    }),
  )
}

export async function action({ request, context, params }: Route.ActionArgs) {
  const user = requireUser(context)
  const parsedParams = ArtifactIdParamsSchema.safeParse(params)
  if (!parsedParams.success) {
    return refusalResponse('artifact-not-found')
  }
  const { id } = parsedParams.data
  const db = createDb()
  const authority = getCliAuthority(context)
  const publisher = authority?.kind === 'publisher'
  const agentAuthority = cliAgentAuthority(authority)
  const searchParams = new URL(request.url).searchParams
  if (publisher && searchParams.getAll('artifact_kind').length > 1) {
    return errorResponse('validation-failed', 'Invalid version query.', 400)
  }
  if (
    publisher &&
    (!(
      searchParams.get('expected_version')?.trim() ||
      (searchParams.get('artifact_kind') === 'static_site' &&
        searchParams.get('base_version')?.trim())
    ) ||
      searchParams.getAll('expected_version').length > 1)
  )
    return errorResponse(
      'expected-version-required',
      'Publisher updates require the current version id.',
      400,
    )
  if (
    publisher &&
    Array.from(searchParams.keys()).some(
      (key) =>
        ![
          'expected_version',
          'label',
          'artifact_kind',
          'base_version',
          'delete_path',
        ].includes(key),
    )
  )
    return cliScopeDeniedResponse()
  if (
    publisher &&
    searchParams.get('artifact_kind') !== 'static_site' &&
    ['artifact_kind', 'base_version', 'delete_path'].some((key) =>
      searchParams.has(key),
    )
  )
    return cliScopeDeniedResponse()
  if (
    publisher &&
    searchParams.has('base_version') &&
    searchParams.has('expected_version') &&
    searchParams.get('base_version') !== searchParams.get('expected_version')
  )
    return errorResponse(
      'validation-failed',
      'Conflicting version preconditions.',
      400,
    )
  const labels = searchParams.getAll('label')
  if (labels.length > 1) {
    return errorResponse(
      'validation-failed',
      'Label must be specified only once.',
      400,
    )
  }
  const bases = searchParams.getAll('base_version')
  if (bases.length > 1)
    return errorResponse(
      'validation-failed',
      'Base version must be specified only once.',
      400,
    )
  const rawKindHint = searchParams.get('artifact_kind')
  const parsedQuery = ArtifactVersionUpdateQuerySchema.safeParse({
    label: labels[0],
    base_version: bases[0],
    delete_path: searchParams.has('delete_path')
      ? searchParams.getAll('delete_path')
      : undefined,
    expected_version: searchParams.get('expected_version') ?? undefined,
    ...(rawKindHint === null || rawKindHint === 'static_site'
      ? { artifact_kind: rawKindHint ?? undefined }
      : {}),
  })
  if (!parsedQuery.success) {
    return errorResponse('validation-failed', 'Invalid version query.', 400)
  }
  const expectedCurrentVersionId =
    parsedQuery.data.base_version ??
    (parsedQuery.data.expected_version?.trim() || null)
  if (agentAuthority !== null && !expectedCurrentVersionId)
    return refusalResponse('expected-version-required')
  const ctx = context.get(ctxContext)
  const waitUntil = (promise: Promise<unknown>) => ctx.waitUntil(promise)
  const permission = await checkUploadAccess(user)
  if (permission.kind !== 'allowed') {
    return selfUploadDisabledResponse()
  }
  const kindHint = parsedQuery.data.artifact_kind
  if (kindHint === 'static_site') {
    return contractVersionResponse(
      { db, writer: cliSkillWriter(user, authority, request), artifactId: id },
      await runStaticSiteVersionUpload(db, request, user, id, {
        waitUntil,
        baseVersionId: parsedQuery.data.base_version,
        deletePaths: parsedQuery.data.delete_path,
        ...(parsedQuery.data.label !== undefined
          ? { label: parsedQuery.data.label }
          : {}),
        ...(authority ? { authority } : {}),
        ...(expectedCurrentVersionId ? { expectedCurrentVersionId } : {}),
        ...(agentAuthority !== null
          ? { agentProfileId: agentAuthority.agentProfileId }
          : {}),
      }),
      parsedQuery.data.label ?? null,
    )
  }

  const form = await request.formData()
  if (
    publisher &&
    (Array.from(form.keys()).some((key) => !['file', 'image'].includes(key)) ||
      form.getAll('file').length !== 1)
  )
    return cliScopeDeniedResponse()
  const parsedForm = ArtifactVersionUpdateFormSchema.safeParse({
    file: [form.get('file')],
  })
  if (!parsedForm.success) {
    return errorResponse('missing-file', 'File is required.', 400)
  }
  const file = form.get('file')
  if (!(file instanceof File)) {
    return errorResponse('missing-file', 'File is required.', 400)
  }

  const actor = getActor(context)
  if (!actor) return refusalResponse('artifact-not-found')
  const result = await publish({
    db,
    actor,
    target: {
      kind: 'update',
      ...(parsedQuery.data.label !== undefined
        ? { label: parsedQuery.data.label }
        : {}),
      artifactId: id,
      ...(expectedCurrentVersionId
        ? { expectedVersionId: expectedCurrentVersionId }
        : {}),
    },
    content: {
      kind: 'file',
      path: file.name,
      bytes: file,
      mediaType: file.type,
      images: imageParts(form),
    },
    waitUntil,
  })
  if (result.kind === 'forbidden') {
    return refusalResponse('artifact-not-found')
  }
  if (result.kind === 'expected-version-required') {
    return refusalResponse('expected-version-required')
  }
  if (result.kind === 'ok') {
    const visibility = publisher ? 'private' : await shareableVisibility(db, id)
    const skillCheck = await recordSkillCheck(
      db,
      cliSkillWriter(user, authority, request),
      {
        artifactId: id,
        versionId: result.versionId,
      },
    )
    return Response.json(
      ArtifactVersionUpdateResponseSchema.parse({
        id,
        versionId: result.versionId,
        number: result.number,
        label: parsedQuery.data.label ?? null,
        shareUrl: shareableUrl(
          new URL(request.url).origin,
          id,
          visibility,
          isProduction(env),
          devAppPort(env),
        ),
        ...missingImagesField(result.missingImages),
        ...(skillCheck ? { skill_check: skillCheck } : {}),
      }),
    )
  }
  if (result.kind === 'version-conflict')
    return errorResponse(
      'version_conflict',
      'The artifact changed before the update was committed.',
      409,
      { details: { current_version_id: result.currentVersionId } },
    )
  return createVersionFailureResponse(result, () =>
    errorResponse('copy-forbidden', 'This file cannot be copied.', 403),
  )
}

async function contractVersionResponse(
  skill: { db: Kysely<DB>; writer: SkillReader | null; artifactId: string },
  response: Response,
  label: string | null,
): Promise<Response> {
  if (!response.ok) return response
  const parsed = ArtifactVersionUpdateResponseSchema.parse(
    await response.json(),
  )
  const skillCheck = await recordSkillCheck(skill.db, skill.writer, {
    artifactId: skill.artifactId,
    versionId: parsed.versionId,
  })
  const body = ArtifactVersionUpdateResponseSchema.parse({
    ...parsed,
    label,
    ...(skillCheck ? { skill_check: skillCheck } : {}),
  })
  return new Response(JSON.stringify(body), {
    status: response.status,
    headers: response.headers,
  })
}
