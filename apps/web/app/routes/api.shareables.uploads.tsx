import { imageParts, missingImagesField } from '~/lib/image-parts'
import { cliScopeDeniedResponse } from '~/lib/cli-agent-operations'
import {
  allowsHumanCliMutation,
  cliAgentAuthority,
  type CliAuthority,
} from '~/lib/cli-authority-policy'
import {
  FormDataParseError,
  MaxFilesExceededError,
  parseFormData,
} from '@remix-run/form-data-parser'
import {
  ArtifactUploadFormSchema,
  ArtifactUploadQuerySchema,
  ArtifactUploadResponseSchema,
} from '@artifactshare/contract'
import {
  MaxFileSizeExceededError,
  MaxPartsExceededError,
  MaxTotalSizeExceededError,
} from '@remix-run/multipart-parser'
import { env } from 'cloudflare:workers'
import {
  errorResponse,
  contributorGuardrailResponse,
  keyConflictResponse,
  rejectWorkspaceUnavailable,
  workspaceAccessRevokedResponse,
  linkPublishRateLimitedResponse,
  selfUploadDisabledResponse,
  refusalResponse,
} from '~/lib/api-errors'
import { MAX_GRANT_EMAILS } from '~/lib/grant-emails'
import { createVersionFailureResponse } from '~/services/create-version-response.server'
import { nowIso } from '~/lib/datetime'
import { isProduction, shareableUrl, devAppPort } from '~/lib/hosts'
import { isOrgWorkspace } from '~/lib/user'
import { visibilityForContainer, type Visibility } from '~/lib/shareable-types'
import { checkUploadAccess } from '~/services/upload/upload-access.server'
import { requireUserApiWithBearerMiddleware } from '~/middleware/auth'
import {
  ctxContext,
  getActor,
  getCliAuthority,
  requireUser,
} from '~/middleware/context'
import * as middlewareContext from '~/middleware/context'
import { recordFirstArtifactPost } from '~/services/first-post-analytics.server'
import { getAnalyticsConsent } from '~/lib/analytics-consent.server'
import { resolveAnalyticsConsent } from '~/lib/analytics-consent'
import {
  artifactIdForKey,
  normalizeArtifactKey,
  resolveArtifactKey,
  type ResolveArtifactKeyResult,
} from '~/services/artifact/artifact-keys.server'
import { createDb } from '~/services/db.server'
import { resolveUploadContainer } from '~/modules/organize'
import { publish } from '~/modules/publish'
import {
  staticSitePublishResponse,
  staticSiteRequestContent,
} from '~/modules/publish'
import { slackReauthorizationWarnings } from '~/services/slack/slack-notifications.server'
import type { Kysely } from 'kysely'
import type { DB } from '~/types/db'
import { buildUpgradeRequest } from '~/services/upgrade-request.server'
import { DEFAULT_LOCALE, isSupportedLocale } from '~/i18n/messages'
import {
  ARTIFACT_KEY_MAX_LENGTH,
  ARTIFACT_UPLOAD_LIMITS,
  STATIC_SITE_UPLOAD_LIMITS,
} from '~/lib/product-contracts'
import type { Route } from './+types/api.shareables.uploads'
import { assertNever } from '~/lib/assert-never'
import {
  actorFrom,
  isAgentPublishableDestination,
  loadPublisherArtifact,
  type PublisherAuthority,
} from '~/modules/access'
import type { SessionUser } from '~/lib/user'
import {
  cliSkillWriter,
  recordSkillCheck,
} from '~/services/skill/skill-check.server'
import type { SkillReader } from '~/services/skill/skill-read.server'

export const middleware = [requireUserApiWithBearerMiddleware]

const LEGACY_MULTIPART_MAX_FILES = STATIC_SITE_UPLOAD_LIMITS.files + 1
export const LEGACY_MULTIPART_UPLOAD_ENVELOPE = {
  maxFiles: LEGACY_MULTIPART_MAX_FILES,
  maxFileBytes: ARTIFACT_UPLOAD_LIMITS.totalBytes,
  maxTotalBytes: ARTIFACT_UPLOAD_LIMITS.totalBytes,
  maxParts: LEGACY_MULTIPART_MAX_FILES + 3 + MAX_GRANT_EMAILS * 2,
} as const

export async function action({ request, context }: Route.ActionArgs) {
  const user = requireUser(context)
  const ctx = context.get(ctxContext)
  const waitUntil = (promise: Promise<unknown>) => ctx.waitUntil(promise)
  const db = createDb()
  const authority = getCliAuthority(context)
  const publisher = authority?.kind === 'publisher'
  const agentAuthority = cliAgentAuthority(authority)

  const searchParams = new URL(request.url).searchParams
  const query = parseUploadQuery(searchParams, publisher)
  if (query.kind === 'refused') return query.response
  const { publishKey, expectedCurrentVersionId, keyVisibility } = query

  if (query.staticSite) {
    return await uploadStaticSiteWithSession(
      db,
      request,
      user,
      publishKey,
      (middlewareContext.authSourceContext &&
        context.get(middlewareContext.authSourceContext)) === 'bearer'
        ? 'cli'
        : 'web',
      waitUntil,
      authority,
      expectedCurrentVersionId,
      query.containerId,
      keyVisibility,
    )
  }

  const formResult = await parseUploadFormData(request)
  if (formResult instanceof Response) return formResult
  const upload = parseUploadForm(formResult, {
    publisher,
    searchParams,
    orgWorkspace: isOrgWorkspace(user),
  })
  if (upload.kind === 'refused') return upload.response
  const {
    file,
    images,
    visibility,
    grantEmails: initialGrantEmails,
    containerId,
    linkExpiry,
    slackNotify,
  } = upload
  if (
    agentAuthority !== null &&
    (visibility === 'private' ||
      visibility === 'link' ||
      !(await isAgentPublishableDestination(
        db,
        user,
        agentAuthority,
        containerId,
      )))
  ) {
    return errorResponse(
      'forbidden',
      'CLI agent scope does not allow this upload.',
      403,
    )
  }
  if (linkExpiry.kind === 'invalid') {
    return errorResponse(
      'link-expiry-invalid',
      'link_expires_at must be a future RFC3339 UTC timestamp or null.',
      400,
    )
  }

  const authorized = await resolveAndAuthorizeUpload(db, user, containerId)
  if (authorized.kind === 'response') return authorized.response

  if (publishKey !== null && authority?.kind === 'publisher') {
    const earlier = await earlierPublisherUpload(
      db,
      authority,
      {
        ownerUserId: user.id,
        containerId: authorized.destination.containerId,
        stableKey: publishKey,
      },
      request,
    )
    if (earlier) return earlier
  } else if (publishKey !== null) {
    const resolution = await resolveArtifactKey(
      db,
      user,
      containerId,
      publishKey,
      'single_file',
    )
    const failure = keyResolutionFailureResponse(resolution)
    if (failure) return failure
    if (resolution.kind === 'update') {
      if (agentAuthority !== null && !expectedCurrentVersionId) {
        return refusalResponse('expected-version-required')
      }
      const requestedVisibility =
        keyVisibility === undefined
          ? undefined
          : visibilityForContainer(
              keyVisibility,
              authorized.destination.containerKind,
            )
      if (
        requestedVisibility !== undefined &&
        requestedVisibility !== resolution.visibility
      ) {
        return errorResponse(
          'key-visibility-mismatch',
          'Resending does not change visibility. No version was created.',
          409,
          {
            details: {
              artifact_id: resolution.shareableId,
              current_visibility: resolution.visibility,
              requested_visibility: requestedVisibility,
              requires_human: !allowsHumanCliMutation(authority, true),
            },
          },
        )
      }
      const actor = getActor(context)
      if (!actor)
        return errorResponse('forbidden', 'Upload is not allowed.', 403)
      const updated = await publish({
        db,
        actor,
        target: {
          kind: 'update',
          artifactId: resolution.shareableId,
          ...(expectedCurrentVersionId
            ? { expectedVersionId: expectedCurrentVersionId }
            : {}),
        },
        content: {
          kind: 'file',
          path: file.name,
          bytes: file,
          mediaType: file.type,
          images,
        },
        touchArtifactKeyId: resolution.keyId,
        waitUntil,
      })
      if (updated.kind === 'expected-version-required') {
        return refusalResponse('expected-version-required')
      }
      if (updated.kind === 'forbidden') {
        return errorResponse('forbidden', 'Upload is not allowed.', 403)
      }
      if (updated.kind !== 'ok') {
        if (updated.kind === 'version-conflict') {
          return errorResponse(
            'version_conflict',
            'The artifact changed before the update was committed.',
            409,
            { details: { current_version_id: updated.currentVersionId } },
          )
        }
        if (updated.kind === 'quota-exceeded') {
          return storageQuotaExceededResponse(
            db,
            user,
            authorized.destination.workspaceId,
          )
        }
        return createVersionFailureResponse(updated, keyKindMismatchResponse)
      }
      const skillCheck = await recordSkillCheck(
        db,
        cliSkillWriter(user, authority, request),
        {
          artifactId: resolution.shareableId,
          versionId: updated.versionId,
        },
      )
      return Response.json(
        ArtifactUploadResponseSchema.parse({
          id: resolution.shareableId,
          versionId: updated.versionId,
          artifactKind: updated.artifactKind,
          visibility: resolution.visibility,
          link_expires_at: resolution.linkExpiresAt,
          containerId,
          shareUrl: shareableUrl(
            new URL(request.url).origin,
            resolution.shareableId,
            resolution.visibility,
            isProduction(env),
            devAppPort(env),
          ),
          created: false,
          ...missingImagesField(updated.missingImages),
          ...(skillCheck ? { skill_check: skillCheck } : {}),
        }),
      )
    }
  }

  const actor = getActor(context)
  if (!actor) return errorResponse('forbidden', 'Upload is not allowed.', 403)
  const result = await publish({
    db,
    actor,
    destination:
      containerId === null
        ? { kind: 'home' }
        : { kind: 'project', id: containerId },
    target: { kind: 'create' },
    content: {
      kind: 'file',
      path: file.name,
      bytes: file,
      mediaType: file.type,
      images,
    },
    visibility,
    grantEmails: initialGrantEmails,
    idempotencyKey: publishKey ?? undefined,
    notify: { slack: slackNotify },
    ...(linkExpiry.value !== undefined
      ? { linkExpiresAt: linkExpiry.value }
      : {}),
  })
  if (result.kind === 'expected-version-required') {
    return refusalResponse('expected-version-required')
  }
  if (result.kind === 'forbidden') {
    return errorResponse('forbidden', 'Upload is not allowed.', 403)
  }
  switch (result.kind) {
    case 'ok': {
      const channel: 'web' | 'cli' =
        (middlewareContext.authSourceContext &&
          context.get(middlewareContext.authSourceContext)) === 'bearer'
          ? 'cli'
          : 'web'
      await recordFirstArtifactPost(db, user, {
        channel,
        sendToGa: firstPostShouldSend(request, channel),
        waitUntil,
      })
      const skillCheck = await recordSkillCheck(
        db,
        cliSkillWriter(user, authority, request),
        {
          artifactId: result.id,
          versionId: result.versionId,
        },
      )
      return Response.json(
        ArtifactUploadResponseSchema.parse({
          id: result.id,
          versionId: result.versionId,
          artifactKind: result.artifactKind,
          visibility: result.visibility,
          link_expires_at: result.linkExpiresAt,
          containerId,
          shareUrl: shareableUrl(
            new URL(request.url).origin,
            result.id,
            result.visibility,
            isProduction(env),
            devAppPort(env),
          ),
          ...(publishKey !== null ? { created: true } : {}),
          ...missingImagesField(result.missingImages),
          ...(skillCheck ? { skill_check: skillCheck } : {}),
          ...(slackReauthorizationWarnings(
            result.slackNotificationSuppressed,
            user.locale,
          )
            ? {
                warnings: slackReauthorizationWarnings(
                  result.slackNotificationSuppressed,
                  user.locale,
                ),
              }
            : {}),
        }),
      )
    }
    case 'unsupported-type':
      return errorResponse(
        'unsupported-type',
        'Only `.html`, `.md`, `.pdf`, and `.mp4` files are supported for now.',
        415,
      )
    case 'invalid-path':
      return errorResponse(
        'invalid-path',
        'File name contains unsupported characters.',
        400,
      )
    case 'too-large':
      return errorResponse('too-large', 'File is larger than 25 MB.', 413)
    case 'storage-failed':
      return errorResponse(
        'storage-failed',
        'Could not save the file. Try again.',
        502,
      )
    case 'invalid-image':
      return errorResponse(result.code, result.message, 400)
    case 'quota-exceeded':
      return storageQuotaExceededResponse(
        db,
        user,
        authorized.destination.workspaceId,
      )
    case 'workspace-access-revoked':
      return workspaceAccessRevokedResponse()
    case 'contributor-limit-exceeded':
      return contributorGuardrailResponse()
    case 'workspace-unavailable':
      return errorResponse(
        'workspace-unavailable',
        'Workspace visibility is unavailable for this account.',
        400,
      )
    case 'link-sharing-disabled':
      return refusalResponse('link-sharing-disabled')
    case 'link-publish-rate-limited':
      return linkPublishRateLimitedResponse(result)
    case 'link-expiry-invalid':
      return errorResponse(
        'link-expiry-invalid',
        'The link expiry is invalid for this workspace policy.',
        400,
      )
    case 'invalid-container':
      return errorResponse(
        'invalid-container',
        'Invalid upload destination.',
        400,
      )
    case 'too-many-grants':
      return errorResponse(
        'invalid-grants',
        `Add up to ${result.limit} email addresses.`,
        400,
      )
    case 'bot-artifact-grant-unsupported':
      return errorResponse(
        'bot-artifact-grant-unsupported',
        'Bots cannot receive artifact-level grants. Share the project with the bot instead.',
        400,
      )
    case 'id-exhausted':
      return errorResponse(
        'id-exhausted',
        'Could not allocate a unique share ID. Please retry.',
        500,
      )
    case 'key-conflict':
      return keyConflictResponse()
    default: {
      return assertNever(result)
    }
  }
}

async function storageQuotaExceededResponse(
  db: Kysely<DB>,
  user: Parameters<typeof buildUpgradeRequest>[0]['actor'] & {
    locale: string | null
  },
  billingWorkspaceId: string,
): Promise<Response> {
  const workspace = await db
    .selectFrom('workspaces')
    .select('plan')
    .where('id', '=', billingWorkspaceId)
    .executeTakeFirst()
  const observedPlan = workspace?.plan === 'free' ? 'free' : null
  const upgradeRequest = observedPlan
    ? await buildUpgradeRequest({
        db,
        actor: user,
        billingWorkspaceId,
        limitType: 'storage',
        observedPlan,
        locale: isSupportedLocale(user.locale) ? user.locale : DEFAULT_LOCALE,
        appBaseUrl: env.BETTER_AUTH_URL,
      })
    : null
  return errorResponse('quota-exceeded', 'Storage quota exceeded.', 413, {
    ...(upgradeRequest && { details: { upgrade_request: upgradeRequest } }),
    headers: { 'Cache-Control': 'no-store' },
  })
}

async function resolveAndAuthorizeUpload(
  db: Kysely<DB>,
  user: {
    id: string
    email?: string | null
    emailVerified: boolean
    workspaceId: string
    selfUploadEnabled?: boolean
    hd?: string | null
  },
  containerId: string | null,
): Promise<
  | {
      kind: 'ok'
      destination: {
        containerId: string
        containerKind: 'inbox' | 'project'
        workspaceId: string
      }
    }
  | { kind: 'response'; response: Response }
> {
  const destination = await resolveUploadContainer(
    db,
    user,
    containerId,
    nowIso(),
  )
  if (destination.kind !== 'ok') {
    return {
      kind: 'response',
      response: errorResponse(
        'invalid-container',
        'Invalid upload destination.',
        400,
      ),
    }
  }
  const permission = await checkUploadAccess(user)
  if (permission.kind !== 'allowed') {
    return {
      kind: 'response',
      response: selfUploadDisabledResponse(),
    }
  }
  return { kind: 'ok', destination }
}

function firstPostShouldSend(
  request: Request,
  channel: 'web' | 'cli',
): boolean {
  if (channel !== 'web') return true
  return resolveAnalyticsConsent(
    getAnalyticsConsent(request),
    request.cf?.country as string | undefined,
  ).shouldLoadAnalytics
}

async function uploadStaticSiteWithSession(
  db: Kysely<DB>,
  request: Request,
  user: SessionUser,
  publishKey: string | null,
  channel: 'web' | 'cli',
  waitUntil: (promise: Promise<unknown>) => void,
  authority: CliAuthority | null,
  expectedCurrentVersionId?: string | null,
  queryContainerId?: string,
  keyVisibility?: Visibility,
): Promise<Response> {
  const agentAuthority = cliAgentAuthority(authority)
  const containerId = parseUploadContainerId(queryContainerId)
  if (
    agentAuthority !== null &&
    !(await isAgentPublishableDestination(
      db,
      user,
      agentAuthority,
      containerId,
    ))
  ) {
    return errorResponse(
      'forbidden',
      'CLI agent scope does not allow this upload.',
      403,
    )
  }

  const authorized = await resolveAndAuthorizeUpload(db, user, containerId)
  if (authorized.kind === 'response') return authorized.response

  let target:
    | { kind: 'create' }
    | {
        kind: 'update'
        artifactId: string
        expectedVersionId?: string
      } = { kind: 'create' }
  let touchArtifactKeyId: string | null = null
  let updateOkFields:
    | {
        visibility: Visibility
        link_expires_at?: string | null
        created: false
      }
    | undefined

  if (publishKey !== null) {
    const resolution = await resolveArtifactKey(
      db,
      user,
      containerId,
      publishKey,
      'static_site',
    )
    const failure = keyResolutionFailureResponse(resolution)
    if (failure) return failure
    if (resolution.kind === 'update') {
      if (agentAuthority !== null && !expectedCurrentVersionId) {
        return refusalResponse('expected-version-required')
      }
      const requestedVisibility =
        keyVisibility === undefined
          ? undefined
          : visibilityForContainer(
              keyVisibility,
              authorized.destination.containerKind,
            )
      if (
        requestedVisibility !== undefined &&
        requestedVisibility !== resolution.visibility
      ) {
        return errorResponse(
          'key-visibility-mismatch',
          'Resending does not change visibility. No version was created.',
          409,
          {
            details: {
              artifact_id: resolution.shareableId,
              current_visibility: resolution.visibility,
              requested_visibility: requestedVisibility,
              requires_human: !allowsHumanCliMutation(authority, true),
            },
          },
        )
      }
      target = {
        kind: 'update',
        artifactId: resolution.shareableId,
        ...(expectedCurrentVersionId
          ? { expectedVersionId: expectedCurrentVersionId }
          : {}),
      }
      touchArtifactKeyId = resolution.keyId
      updateOkFields = {
        visibility: resolution.visibility,
        link_expires_at: resolution.linkExpiresAt,
        created: false,
      }
    }
  }

  const content = staticSiteRequestContent(request, {
    expectedContainerId: containerId,
  })
  const actor = actorFrom(user, authority, { via: channel })
  if (!actor) return errorResponse('forbidden', 'Upload is not allowed.', 403)
  const publishResult =
    target.kind === 'create'
      ? await publish({
          db,
          actor,
          destination:
            containerId === null
              ? { kind: 'home' }
              : { kind: 'project', id: containerId },
          target,
          content,
          notify: { slack: true },
          idempotencyKey: publishKey ?? undefined,
          waitUntil,
        })
      : await publish({
          db,
          actor,
          target,
          content,
          touchArtifactKeyId,
          waitUntil,
        })
  if (publishResult.kind === 'expected-version-required') {
    return refusalResponse('expected-version-required')
  }
  if (publishResult.kind === 'forbidden') {
    return errorResponse(
      'forbidden',
      'CLI agent scope does not allow this upload.',
      403,
    )
  }
  const response = staticSitePublishResponse(request, publishResult, {
    ...(target.kind === 'create' && publishKey !== null
      ? { created: true }
      : {}),
    ...(target.kind === 'update' && updateOkFields ? updateOkFields : {}),
    locale: user.locale,
  })
  if (target.kind === 'create' && response.ok)
    await recordFirstArtifactPost(db, user, {
      channel,
      sendToGa: firstPostShouldSend(request, channel),
      waitUntil,
    })
  if (await hasErrorCode(response, 'quota-exceeded')) {
    return storageQuotaExceededResponse(
      db,
      user,
      authorized.destination.workspaceId,
    )
  }
  return contractUploadResponse(
    db,
    cliSkillWriter(user, authority, request),
    response,
  )
}

async function contractUploadResponse(
  db: Kysely<DB>,
  writer: SkillReader | null,
  response: Response,
): Promise<Response> {
  if (!response.ok) return response
  const body = ArtifactUploadResponseSchema.parse(await response.json())
  const skillCheck = await recordSkillCheck(db, writer, {
    artifactId: body.id,
    versionId: body.versionId,
  })
  return new Response(
    JSON.stringify(skillCheck ? { ...body, skill_check: skillCheck } : body),
    {
      status: response.status,
      headers: response.headers,
    },
  )
}

async function earlierPublisherUpload(
  db: Kysely<DB>,
  authority: PublisherAuthority,
  key: Parameters<typeof artifactIdForKey>[1],
  request: Request,
): Promise<Response | null> {
  const artifactId = await artifactIdForKey(db, key)
  if (artifactId === null) return null
  const artifact = await loadPublisherArtifact(
    db,
    key.ownerUserId,
    authority,
    artifactId,
  )
  if (!artifact?.current_version_id) return keyTargetMovedResponse()
  if (artifact.artifact_kind === 'static_site') return keyKindMismatchResponse()
  return Response.json(
    ArtifactUploadResponseSchema.parse({
      id: artifact.id,
      versionId: artifact.current_version_id,
      artifactKind: artifact.artifact_kind,
      visibility: artifact.visibility,
      link_expires_at: artifact.link_expires_at,
      containerId: artifact.container_id,
      shareUrl: `${new URL(request.url).origin}/a/${artifact.id}`,
      created: false,
    }),
  )
}

async function hasErrorCode(response: Response, code: string) {
  if (response.ok) return false
  const body = (await response
    .clone()
    .json()
    .catch(() => null)) as {
    error?: { code?: string }
  } | null
  return body?.error?.code === code
}

function keyResolutionFailureResponse(
  resolution: ResolveArtifactKeyResult,
): Response | null {
  switch (resolution.kind) {
    case 'create':
    case 'update':
      return null
    case 'invalid-container':
      return errorResponse(
        'invalid-container',
        'Invalid upload destination.',
        400,
      )
    case 'key-target-moved':
      return keyTargetMovedResponse()
    case 'key-kind-mismatch':
      return keyKindMismatchResponse()
  }
}

function keyTargetMovedResponse(): Response {
  return errorResponse(
    'key-target-moved',
    'The artifact for this key moved to another destination.',
    409,
  )
}

function keyKindMismatchResponse(): Response {
  return errorResponse(
    'key-kind-mismatch',
    'The artifact for this key does not match this input kind.',
    409,
  )
}

type UploadRefusal = { kind: 'refused'; response: Response }

function refused(response: Response): UploadRefusal {
  return { kind: 'refused', response }
}

function parseUploadQuery(searchParams: URLSearchParams, publisher: boolean) {
  if (
    publisher &&
    (Array.from(searchParams.keys()).some(
      (key) => !['visibility', 'artifact_kind', 'publish_key'].includes(key),
    ) ||
      ['visibility', 'artifact_kind', 'publish_key'].some(
        (key) => searchParams.getAll(key).length > 1,
      ) ||
      (searchParams.has('publish_key') && searchParams.has('artifact_kind')) ||
      (searchParams.has('visibility') &&
        searchParams.get('visibility') !== 'private') ||
      (searchParams.has('artifact_kind') &&
        searchParams.get('artifact_kind') !== 'static_site'))
  )
    return refused(cliScopeDeniedResponse())
  const rawPublishKey = searchParams.get('publish_key')
  const rawKindHint = searchParams.get('artifact_kind')
  const parsedQuery = ArtifactUploadQuerySchema.safeParse({
    publish_key: rawPublishKey ?? undefined,
    key_visibility: searchParams.get('key_visibility') ?? undefined,
    expected_version: searchParams.get('expected_version') ?? undefined,
    ...(rawKindHint === null || rawKindHint === 'static_site'
      ? { artifact_kind: rawKindHint ?? undefined }
      : {}),
    container_id: searchParams.get('container_id') ?? undefined,
  })
  if (!parsedQuery.success) {
    return refused(
      errorResponse('validation-failed', 'Invalid upload query.', 400),
    )
  }
  let publishKey: string | null = null
  if (rawPublishKey !== null) {
    publishKey = normalizeArtifactKey(rawPublishKey)
    if (publishKey === null) {
      return refused(
        errorResponse(
          'invalid-key',
          `publish_key must be 1-${ARTIFACT_KEY_MAX_LENGTH} characters after trimming.`,
          400,
        ),
      )
    }
  }
  return {
    kind: 'ok' as const,
    publishKey,
    expectedCurrentVersionId: parsedQuery.data.expected_version?.trim() || null,
    keyVisibility: parsedQuery.data.key_visibility,
    staticSite: parsedQuery.data.artifact_kind === 'static_site',
    containerId: parsedQuery.data.container_id,
  }
}

function parseUploadForm(
  form: FormData,
  context: {
    publisher: boolean
    searchParams: URLSearchParams
    orgWorkspace: boolean
  },
) {
  const { publisher, searchParams } = context
  if (
    publisher &&
    (Array.from(form.keys()).some(
      (key) => !['file', 'image', 'visibility', 'slack_notify'].includes(key),
    ) ||
      form.getAll('file').length !== 1 ||
      form.getAll('visibility').some((value) => value !== 'private') ||
      form.getAll('visibility').length > 1 ||
      form.getAll('slack_notify').length > 1 ||
      form.getAll('slack_notify').some((value) => typeof value !== 'string') ||
      (searchParams.has('visibility') &&
        searchParams.get('visibility') !== 'private'))
  )
    return refused(cliScopeDeniedResponse())
  const rawArtifactKind = form.get('artifact_kind')
  if (rawArtifactKind !== null) {
    return refused(
      typeof rawArtifactKind === 'string'
        ? errorResponse(
            'unknown-artifact-kind',
            `Unknown artifact_kind: ${rawArtifactKind}`,
            400,
          )
        : errorResponse(
            'invalid-artifact-kind',
            'artifact_kind must be a string.',
            400,
          ),
    )
  }
  const parsedVisibility = ArtifactUploadFormSchema.shape.visibility.safeParse(
    form.get('visibility') ?? undefined,
  )
  if (!parsedVisibility.success) {
    return refused(
      errorResponse('invalid-visibility', 'Invalid visibility value.', 400),
    )
  }
  const visibility = parsedVisibility.data ?? 'private'
  const unavailable = rejectWorkspaceUnavailable(
    visibility,
    context.orgWorkspace,
  )
  if (unavailable) return refused(unavailable)

  const parsedForm = ArtifactUploadFormSchema.omit({
    link_expires_at: true,
    visibility: true,
  }).safeParse({
    file: [form.get('file')],
    grant_email:
      form.getAll('grant_email').length > 0
        ? form.getAll('grant_email')
        : undefined,
    container_id: form.get('container_id') ?? undefined,
    slack_notify: form.get('slack_notify') === 'false' ? 'false' : undefined,
  })
  if (!parsedForm.success) {
    return refused(uploadFormContractError(parsedForm.error, 'single'))
  }
  const file = form.get('file')
  if (!(file instanceof File)) {
    return refused(errorResponse('missing-file', 'File is required.', 400))
  }
  return {
    kind: 'ok' as const,
    file,
    images: imageParts(form),
    visibility,
    grantEmails: parsedForm.data.grant_email ?? [],
    containerId: parseUploadContainerId(parsedForm.data.container_id),
    linkExpiry: parseUploadLinkExpiry(form.get('link_expires_at')),
    slackNotify: parsedForm.data.slack_notify !== 'false',
  }
}

async function parseUploadFormData(
  request: Request,
): Promise<FormData | Response> {
  try {
    return await parseFormData(
      request,
      {
        maxFiles: LEGACY_MULTIPART_UPLOAD_ENVELOPE.maxFiles,
        maxFileSize: LEGACY_MULTIPART_UPLOAD_ENVELOPE.maxFileBytes,
        maxParts: LEGACY_MULTIPART_UPLOAD_ENVELOPE.maxParts,
        maxTotalSize: LEGACY_MULTIPART_UPLOAD_ENVELOPE.maxTotalBytes,
      },
      (file) => file,
    )
  } catch (error) {
    const response = uploadParseErrorResponse(error)
    if (response) return response
    throw error
  }
}

function uploadParseErrorResponse(error: unknown): Response | null {
  if (error instanceof MaxFilesExceededError) {
    return errorResponse(
      'too-many-files',
      `Uploads can include at most ${LEGACY_MULTIPART_UPLOAD_ENVELOPE.maxFiles} files.`,
      400,
    )
  }
  if (
    error instanceof MaxFileSizeExceededError ||
    error instanceof MaxTotalSizeExceededError
  ) {
    return errorResponse('too-large', 'Upload is larger than 25 MB.', 413)
  }
  if (error instanceof MaxPartsExceededError) {
    return errorResponse('too-many-parts', 'Upload has too many parts.', 400)
  }
  if (error instanceof FormDataParseError) {
    return errorResponse('invalid-form-data', 'Invalid upload form data.', 400)
  }
  return null
}

function uploadFormContractError(
  error: {
    issues: readonly { path: readonly PropertyKey[] }[]
  },
  mode: 'single' | 'static',
): Response {
  const hasIssue = (field: string) =>
    error.issues.some((issue) => issue.path[0] === field)
  const fields =
    mode === 'single'
      ? [
          'visibility',
          'file',
          'grant_email',
          'container_id',
          'link_expires_at',
          'slack_notify',
        ]
      : [
          'visibility',
          'link_expires_at',
          'grant_email',
          'container_id',
          'slack_notify',
        ]
  for (const field of fields) {
    if (!hasIssue(field)) continue
    switch (field) {
      case 'visibility':
        return errorResponse(
          'invalid-visibility',
          'Invalid visibility value.',
          400,
        )
      case 'file':
        return errorResponse('missing-file', 'File is required.', 400)
      case 'grant_email':
        return errorResponse('invalid-grants', 'Invalid grant emails.', 400)
      case 'container_id':
        return errorResponse(
          'invalid-container',
          'Invalid upload destination.',
          400,
        )
      case 'link_expires_at':
        return errorResponse(
          'link-expiry-invalid',
          'link_expires_at must be a future RFC3339 UTC timestamp or null.',
          400,
        )
      case 'slack_notify':
        return errorResponse(
          'invalid-form-data',
          'Invalid upload form data.',
          400,
        )
    }
  }
  return errorResponse('invalid-form-data', 'Invalid upload form data.', 400)
}

function parseUploadLinkExpiry(
  value: FormDataEntryValue | null,
): { kind: 'ok'; value?: string | null } | { kind: 'invalid' } {
  if (value === null) return { kind: 'ok' }
  if (typeof value !== 'string') return { kind: 'invalid' }
  if (value === 'null') return { kind: 'ok', value: null }
  return value.length > 0 ? { kind: 'ok', value } : { kind: 'invalid' }
}

function parseUploadContainerId(
  value: string | null | undefined,
): string | null {
  return value === null || value === undefined || value === '' ? null : value
}
