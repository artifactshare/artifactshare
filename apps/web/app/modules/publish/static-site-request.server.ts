import { cliReadAuthority, cliWriteAuthority } from '~/lib/cli-authority-policy'
import {
  FormDataParseError,
  MaxFilesExceededError,
  parseFormData,
} from '@remix-run/form-data-parser'
import { ArtifactUploadFormSchema } from '@artifactshare/contract'
import {
  MaxFileSizeExceededError,
  MaxPartsExceededError,
  MaxTotalSizeExceededError,
} from '@remix-run/multipart-parser'
import {
  errorResponse,
  rejectWorkspaceUnavailable,
  refusalResponse,
} from '~/lib/api-errors'
import { isOrgWorkspace } from '~/lib/user'
import {
  MAX_STATIC_SITE_UPLOAD_FILES,
  STATIC_SITE_MULTIPART_LIMITS,
  staticSiteBundleResponse,
} from '~/services/static-site/static-site-upload-response.server'
import type { Visibility } from '~/lib/shareable-types'
import {
  beginStaticSiteBundleUploadSession,
  beginStaticSiteBundleVersionUploadSession,
  type UploadStaticSiteBundleResult,
} from '~/services/static-site/static-site-upload-session.server'
import type {
  StaticSiteContent,
  StaticSiteContentSessionContext,
  StaticSiteContentSessionResult,
} from './session-types.server'

type StaticSiteUploadRejectedResult = Exclude<
  UploadStaticSiteBundleResult,
  { kind: 'ok' }
>

class StaticSiteUploadRejected extends Error {
  constructor(readonly result: StaticSiteUploadRejectedResult) {
    super(result.kind)
    this.name = 'StaticSiteUploadRejected'
  }
}

export function staticSiteRequestContent(
  request: Request,
  options: {
    expectedContainerId: string | null
  },
): StaticSiteContent {
  return {
    kind: 'site',
    session: {
      publish: (context) =>
        context.target.kind === 'update'
          ? publishStaticSiteUpdate(request, context)
          : publishStaticSiteCreate(request, context, options),
    },
  }
}

async function publishStaticSiteUpdate(
  request: Request,
  context: StaticSiteContentSessionContext,
): Promise<StaticSiteContentSessionResult> {
  if (context.target.kind !== 'update') {
    throw new TypeError('Static-site update adapter requires an update target.')
  }

  const agentAuthority =
    context.authority?.kind === 'publisher'
      ? null
      : cliWriteAuthority(context.authority)
  if (agentAuthority === 'denied')
    return { kind: 'static-site-visibility-forbidden' }
  const begun = await beginStaticSiteBundleVersionUploadSession(
    context.db,
    {
      id: context.user.id,
      email: context.user.email ?? '',
      workspaceId: context.user.workspaceId,
      hd: context.user.hd ?? null,
    },
    context.target.artifactId,
    context.touchArtifactKeyId,
    {
      ...(context.waitUntil ? { waitUntil: context.waitUntil } : {}),
      ...(context.authority ? { authority: context.authority } : {}),
      ...(context.target.expectedVersionId
        ? { expectedCurrentVersionId: context.target.expectedVersionId }
        : {}),
      ...(agentAuthority !== null
        ? { agentProfileId: agentAuthority.agentProfileId }
        : {}),
    },
  )
  if (begun.kind !== 'ok') {
    if (begun.kind === 'not-found') {
      return { kind: 'static-site-session-not-found' }
    }
    return begun
  }
  const { session } = begun

  try {
    const form = await parseFormData(
      request,
      STATIC_SITE_MULTIPART_LIMITS,
      async (file) => {
        if (file.fieldName !== 'file') return file
        const result = await session.addFile(file)
        if (result.kind !== 'ok') throw new StaticSiteUploadRejected(result)
        return null
      },
    )
    if (
      context.authority?.kind === 'publisher' &&
      Array.from(form.keys()).length > 0
    ) {
      await session.abort()
      return { kind: 'static-site-visibility-forbidden' }
    }
  } catch (error) {
    await session.abort()
    if (error instanceof StaticSiteUploadRejected) return error.result
    const parseResult = staticSiteParseErrorResult(error)
    if (parseResult) return parseResult
    throw error
  }

  if (session.fileCount === 0) {
    await session.abort()
    return { kind: 'missing-file' }
  }

  const result = await session.commitVersion()
  if (result.kind !== 'ok') return result
  const shareable =
    context.authority?.kind === 'publisher'
      ? null
      : await context.db
          .selectFrom('shareables')
          .select('visibility')
          .where('id', '=', context.target.artifactId)
          .executeTakeFirstOrThrow()
  return {
    kind: 'static-site-update-ok',
    result,
    shareUrlVisibility: shareable?.visibility ?? 'private',
  }
}

async function publishStaticSiteCreate(
  request: Request,
  context: StaticSiteContentSessionContext,
  options: { expectedContainerId: string | null },
): Promise<StaticSiteContentSessionResult> {
  const agentAuthority =
    context.authority?.kind === 'publisher'
      ? null
      : cliReadAuthority(context.authority)
  if (agentAuthority === 'denied')
    return { kind: 'static-site-visibility-forbidden' }
  const begun =
    agentAuthority !== null
      ? await beginStaticSiteBundleUploadSession(
          context.db,
          context.user,
          context.containerId,
          context.idempotencyKey,
          {
            agentProfileId: agentAuthority.agentProfileId,
            authority: context.authority,
          },
        )
      : await beginStaticSiteBundleUploadSession(
          context.db,
          context.user,
          context.containerId,
          context.idempotencyKey,
          ...(context.authority?.kind === 'publisher'
            ? [{ authority: context.authority }]
            : []),
        )
  if (begun.kind !== 'ok') return begun
  const { session } = begun

  let form: FormData
  try {
    form = await parseFormData(
      request,
      STATIC_SITE_MULTIPART_LIMITS,
      async (file) => {
        if (file.fieldName !== 'file') return file
        const result = await session.addFile(file)
        if (result.kind !== 'ok') throw new StaticSiteUploadRejected(result)
        return null
      },
    )
  } catch (error) {
    await session.abort()
    if (error instanceof StaticSiteUploadRejected) return error.result
    const parseResult = staticSiteParseErrorResult(error)
    if (parseResult) return parseResult
    throw error
  }

  if (
    context.authority?.kind === 'publisher' &&
    (Array.from(form.keys()).some(
      (key) => !['visibility', 'slack_notify'].includes(key),
    ) ||
      form.getAll('visibility').some((value) => value !== 'private') ||
      form.getAll('visibility').length > 1 ||
      form.getAll('slack_notify').length > 1 ||
      form.getAll('slack_notify').some((value) => typeof value !== 'string'))
  ) {
    await session.abort()
    return { kind: 'static-site-visibility-forbidden' }
  }
  const parsedVisibility = ArtifactUploadFormSchema.shape.visibility.safeParse(
    form.get('visibility') ?? undefined,
  )
  if (!parsedVisibility.success) {
    await session.abort()
    return { kind: 'invalid-visibility' }
  }
  const visibility = parsedVisibility.data ?? 'private'
  if (
    agentAuthority !== null &&
    (visibility === 'private' || visibility === 'link')
  ) {
    await session.abort()
    return { kind: 'static-site-visibility-forbidden' }
  }

  const linkExpiry = parseLinkExpiry(form.get('link_expires_at'))
  if (linkExpiry.kind === 'invalid') {
    await session.abort()
    return { kind: 'form-link-expiry-invalid' }
  }
  session.setSlackNotify?.(form.get('slack_notify') !== 'false')
  const unavailable = rejectWorkspaceUnavailable(
    visibility,
    isOrgWorkspace(context.user),
  )
  if (unavailable) {
    await session.abort()
    return { kind: 'workspace-unavailable' }
  }
  if (session.fileCount === 0) {
    await session.abort()
    return { kind: 'missing-file' }
  }

  const parsedForm = ArtifactUploadFormSchema.pick({
    grant_email: true,
    container_id: true,
  }).safeParse({
    grant_email: form.getAll('grant_email'),
    container_id: form.get('container_id') ?? undefined,
  })
  if (!parsedForm.success) {
    await session.abort()
    return staticSiteFormContractResult(parsedForm.error)
  }
  const formContainerId = parsedForm.data.container_id || null
  if (formContainerId !== options.expectedContainerId) {
    await session.abort()
    return { kind: 'invalid-container' }
  }

  return await session.commit(
    visibility,
    parsedForm.data.grant_email ?? [],
    linkExpiry.value,
  )
}

function staticSiteFormContractResult(error: {
  issues: readonly { path: readonly PropertyKey[] }[]
}): StaticSiteContentSessionResult {
  if (error.issues.some((issue) => issue.path[0] === 'grant_email')) {
    return { kind: 'invalid-grants' }
  }
  if (error.issues.some((issue) => issue.path[0] === 'container_id')) {
    return { kind: 'invalid-container' }
  }
  return { kind: 'invalid-form-data' }
}

function staticSiteParseErrorResult(
  error: unknown,
): StaticSiteContentSessionResult | null {
  if (error instanceof MaxFilesExceededError) {
    return { kind: 'too-many-files', limit: MAX_STATIC_SITE_UPLOAD_FILES }
  }
  if (
    error instanceof MaxFileSizeExceededError ||
    error instanceof MaxTotalSizeExceededError
  ) {
    return { kind: 'multipart-too-large' }
  }
  if (error instanceof MaxPartsExceededError) {
    return { kind: 'too-many-parts' }
  }
  if (error instanceof FormDataParseError) {
    return { kind: 'invalid-form-data' }
  }
  return null
}

export function staticSitePublishResponse(
  request: Request,
  result: StaticSiteContentSessionResult,
  extraOkFields: {
    visibility?: Visibility
    link_expires_at?: string | null
    created?: boolean
    locale?: string | null
  } = {},
): Response {
  switch (result.kind) {
    case 'static-site-update-ok':
      return staticSiteBundleResponse(request, result.result, {
        ...extraOkFields,
        shareUrlVisibility: result.shareUrlVisibility,
      })
    case 'static-site-session-not-found':
      return refusalResponse('artifact-not-found')
    case 'copy-forbidden':
      return errorResponse(
        'copy-forbidden',
        'This artifact is not a static site.',
        403,
      )
    case 'static-site-visibility-forbidden':
      return errorResponse(
        'forbidden',
        'CLI agent scope does not allow this visibility.',
        403,
      )
    case 'invalid-visibility':
      return errorResponse(
        'invalid-visibility',
        'Invalid visibility value.',
        400,
      )
    case 'form-link-expiry-invalid':
      return errorResponse(
        'link-expiry-invalid',
        'link_expires_at must be a future RFC3339 UTC timestamp or null.',
        400,
      )
    case 'missing-file':
      return errorResponse('missing-file', 'File is required.', 400)
    case 'invalid-grants':
      return errorResponse('invalid-grants', 'Invalid grant emails.', 400)
    case 'multipart-too-large':
      return errorResponse('too-large', 'Upload is larger than 25 MB.', 413)
    case 'too-many-parts':
      return errorResponse('too-many-parts', 'Upload has too many parts.', 400)
    case 'invalid-form-data':
      return errorResponse(
        'invalid-form-data',
        'Invalid upload form data.',
        400,
      )
    case 'ok':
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
    case 'not-found':
    case 'workspace-access-revoked':
    case 'contributor-limit-exceeded':
    case 'storage-failed':
    case 'workspace-missing':
    case 'workspace-unavailable':
    case 'link-sharing-disabled':
    case 'link-publish-rate-limited':
    case 'link-expiry-invalid':
    case 'invalid-container':
    case 'too-many-grants':
    case 'bot-artifact-grant-unsupported':
    case 'id-exhausted':
    case 'key-conflict':
      return staticSiteBundleResponse(request, result, extraOkFields)
  }
}

function parseLinkExpiry(
  value: FormDataEntryValue | null,
): { kind: 'ok'; value?: string | null } | { kind: 'invalid' } {
  if (value === null) return { kind: 'ok' }
  if (typeof value !== 'string') return { kind: 'invalid' }
  if (value === 'null') return { kind: 'ok', value: null }
  return value.length > 0 ? { kind: 'ok', value } : { kind: 'invalid' }
}
