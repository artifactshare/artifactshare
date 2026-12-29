import type { ApiErrorCode } from '@artifactshare/contract'
import { COMMENT_THREAD_MESSAGE_LIMIT } from '~/lib/comment-limits'
export function errorResponse(
  code: ApiErrorCode,
  message: string,
  status: number,
  options?: { details?: Record<string, unknown>; headers?: HeadersInit },
): Response {
  return Response.json(
    {
      error: {
        code,
        message,
        ...(options?.details ? { details: options.details } : {}),
      },
    },
    { status, headers: options?.headers },
  )
}

export const LINK_SHARING_DISABLED = {
  code: 'link-sharing-disabled',
  message: 'Link sharing is disabled for this workspace.',
} as const

export const AUDIENCE_CHANGE_NOT_ALLOWED =
  'This move changes who can view the file. Ask its owner, a manager of its project, or a workspace admin to move it.'

const REFUSALS = {
  'artifact-not-found': ['not-found', 'Artifact not found.', 404],
  'project-not-found': ['not-found', 'Project not found.', 404],
  forbidden: ['forbidden', 'Forbidden.', 403],
  'link-sharing-disabled': [
    LINK_SHARING_DISABLED.code,
    LINK_SHARING_DISABLED.message,
    403,
  ],
  'expected-version-required': [
    'expected-version-required',
    'Agent updates require the current version id.',
    400,
  ],
  'audience-change-not-allowed': [
    'forbidden',
    AUDIENCE_CHANGE_NOT_ALLOWED,
    403,
  ],
  'invalid-destination': ['invalid-destination', 'Invalid destination.', 400],
  'skill-link-unavailable': [
    'skill-link-unavailable',
    'A skill cannot be shared by link. Choose private, project, or workspace, or share it with people by name.',
    400,
  ],
} as const satisfies Record<string, readonly [ApiErrorCode, string, number]>

export type Refusal = keyof typeof REFUSALS

export function refusalResponse(
  refusal: Refusal,
  options?: { details?: Record<string, unknown>; headers?: HeadersInit },
): Response {
  const [code, message, status] = REFUSALS[refusal]
  return errorResponse(code, message, status, options)
}

export type CliArtifactErrorResult =
  | { kind: 'version-removed' }
  | { kind: 'not-found' }
  | { kind: 'unsupported-kind'; artifactKind: string }
  | { kind: 'source-unavailable' }

export function cliArtifactErrorResponse(
  result: CliArtifactErrorResult,
  unsupportedKindMessage: string,
): Response {
  switch (result.kind) {
    case 'version-removed':
      return errorResponse(
        'version-removed',
        'This version was removed by retention. Omit version_id to read current content.',
        410,
      )
    case 'not-found':
      return refusalResponse('artifact-not-found')
    case 'unsupported-kind':
      return errorResponse('unsupported-kind', unsupportedKindMessage, 400)
    case 'source-unavailable':
      return errorResponse(
        'source-unavailable',
        'Artifact source is unavailable.',
        409,
      )
  }
}

export function rejectWorkspaceUnavailable(
  visibility: unknown,
  isOrg: boolean,
): Response | null {
  if (visibility === 'workspace' && !isOrg) {
    return errorResponse(
      'workspace-unavailable',
      'Workspace visibility is unavailable for this account.',
      400,
    )
  }
  return null
}

export function quotaExceededResponse(): Response {
  return errorResponse('quota-exceeded', 'Storage quota is exceeded.', 413)
}

export function workspaceAccessRevokedResponse(): Response {
  return errorResponse(
    'workspace-access-revoked',
    'Your access to this workspace has been revoked.',
    403,
  )
}

export function contributorGuardrailResponse(): Response {
  return errorResponse(
    'contributor-limit-exceeded',
    'This workspace cannot add more contributors. Contact the Artifact Share team.',
    403,
  )
}

export function keyConflictResponse(): Response {
  return errorResponse(
    'key-conflict',
    'Another share created this key first. Retry to update it.',
    409,
  )
}

export function selfUploadDisabledResponse(): Response {
  return errorResponse(
    'self-upload-disabled',
    'Sign in with Google or Microsoft to upload files.',
    403,
  )
}

export async function readErrorTag(res: Response): Promise<string | undefined> {
  const body = (await res.json().catch(() => null)) as {
    error?: string | { code?: string }
  } | null
  if (typeof body?.error === 'string') return body.error
  return body?.error?.code
}

export type UploadShareableErrorCode =
  | 'missing-file'
  | 'too-many-files'
  | 'too-large'
  | 'file-too-large'
  | 'missing-entrypoint'
  | 'invalid-path'
  | 'path-too-long'
  | 'path-too-deep'
  | 'duplicate-path'
  | 'unsupported-type'
  | 'too-many-parts'
  | 'invalid-form-data'
  | 'invalid-grants'
  | 'invalid-container'
  | 'id-exhausted'
  | 'unknown-artifact-kind'
  | 'invalid-artifact-kind'
  | 'quota-exceeded'
  | 'self-upload-disabled'
  | 'workspace-access-revoked'
  | 'contributor-limit-exceeded'
  | 'storage-failed'
  | 'workspace-unavailable'
  | 'link-sharing-disabled'
  | 'link-expiry-invalid'
  | 'link-publish-rate-limited'

export const UPLOAD_SHAREABLE_ERROR_I18N = {
  'missing-file': 'upload.error.missingFile',
  'too-many-files': 'upload.error.tooManyFiles',
  'too-large': 'upload.error.tooLarge',
  'file-too-large': 'upload.error.fileTooLarge',
  'missing-entrypoint': 'upload.error.missingEntrypoint',
  'invalid-path': 'upload.error.invalidPath',
  'path-too-long': 'upload.error.pathTooLong',
  'path-too-deep': 'upload.error.pathTooDeep',
  'duplicate-path': 'upload.error.duplicatePath',
  'unsupported-type': 'upload.error.unsupportedType',
  'too-many-parts': 'upload.error.generic',
  'invalid-form-data': 'upload.error.generic',
  'invalid-grants': 'upload.error.invalidGrants',
  'invalid-container': 'upload.error.invalidContainer',
  'id-exhausted': 'upload.error.generic',
  'unknown-artifact-kind': 'upload.error.generic',
  'invalid-artifact-kind': 'upload.error.generic',
  'quota-exceeded': 'upload.error.quotaExceeded',
  'self-upload-disabled': 'upload.error.selfUploadDisabled',
  'workspace-access-revoked': 'upload.error.workspaceAccessRevoked',
  'contributor-limit-exceeded': 'upload.error.contributorLimitExceeded',
  'storage-failed': 'upload.error.storageFailed',
  'workspace-unavailable': 'upload.error.workspaceUnavailable',
  'link-sharing-disabled': 'upload.error.linkSharingDisabled',
  'link-expiry-invalid': 'upload.error.linkExpiryInvalid',
  'link-publish-rate-limited': 'upload.error.linkPublishRateLimited',
} as const satisfies Record<UploadShareableErrorCode, string>

export function isUploadShareableErrorCode(
  code: string | undefined,
): code is UploadShareableErrorCode {
  return code !== undefined && code in UPLOAD_SHAREABLE_ERROR_I18N
}

export type ReplaceVersionErrorCode =
  | 'missing-file'
  | 'too-many-files'
  | 'too-large'
  | 'file-too-large'
  | 'missing-entrypoint'
  | 'invalid-path'
  | 'path-too-long'
  | 'path-too-deep'
  | 'duplicate-path'
  | 'unsupported-type'
  | 'too-many-parts'
  | 'invalid-form-data'
  | 'invalid-artifact-kind'
  | 'copy-forbidden'
  | 'self-upload-disabled'
  | 'workspace-access-revoked'
  | 'quota-exceeded'
  | 'storage-failed'
  | 'reauth-required'
  | 'replace-failed-needs-manual-repair'
  | 'version_conflict'

export const REPLACE_VERSION_ERROR_I18N = {
  'missing-file': 'upload.error.missingFile',
  'too-many-files': 'upload.error.tooManyFiles',
  'too-large': 'upload.error.tooLarge',
  'file-too-large': 'upload.error.fileTooLarge',
  'missing-entrypoint': 'upload.error.missingEntrypoint',
  'invalid-path': 'upload.error.invalidPath',
  'path-too-long': 'upload.error.pathTooLong',
  'path-too-deep': 'upload.error.pathTooDeep',
  'duplicate-path': 'upload.error.duplicatePath',
  'unsupported-type': 'upload.error.unsupportedType',
  'too-many-parts': 'upload.error.generic',
  'invalid-form-data': 'upload.error.generic',
  'invalid-artifact-kind': 'upload.error.generic',
  'copy-forbidden': 'upload.error.copyForbidden',
  'self-upload-disabled': 'upload.error.selfUploadDisabled',
  'workspace-access-revoked': 'upload.error.workspaceAccessRevoked',
  'quota-exceeded': 'upload.error.quotaExceeded',
  'storage-failed': 'upload.error.storageFailed',
  'reauth-required': 'reauth.body',
  'replace-failed-needs-manual-repair': 'upload.error.replaceNeedsManualRepair',
  version_conflict: 'upload.error.versionConflict',
} as const satisfies Record<ReplaceVersionErrorCode, string>

export function isReplaceVersionErrorCode(
  code: string | undefined,
): code is ReplaceVersionErrorCode {
  return code !== undefined && code in REPLACE_VERSION_ERROR_I18N
}

export function linkPublishRateLimitedResponse(result: {
  limit: number
  retryAfterSeconds: number
}): Response {
  return errorResponse(
    'link-publish-rate-limited',
    `This new workspace has reached its daily limit of ${result.limit} new link shares; retry in ${Math.ceil(result.retryAfterSeconds / 3600)} hours.`,
    429,
    {
      details: {
        limit: result.limit,
        retryAfterSeconds: result.retryAfterSeconds,
      },
      headers: { 'Retry-After': String(result.retryAfterSeconds) },
    },
  )
}

export function commentPostRefusalResponse(
  result:
    | {
        kind: 'thread-capacity'
      }
    | { kind: 'rate-limited'; retry_after_seconds: number; retry_at: string },
): Response {
  if (result.kind === 'thread-capacity') {
    return errorResponse(
      result.kind,
      `This thread has ${COMMENT_THREAD_MESSAGE_LIMIT} messages. Start a new thread.`,
      409,
    )
  }
  return errorResponse(
    result.kind,
    'Posting limit reached. Wait before retrying.',
    429,
    {
      details: {
        retry_after_seconds: result.retry_after_seconds,
        retry_at: result.retry_at,
      },
      headers: { 'Retry-After': String(result.retry_after_seconds) },
    },
  )
}

export function methodNotAllowed(options?: {
  headers?: HeadersInit
}): Response {
  return new Response('Method Not Allowed', {
    status: 405,
    headers: options?.headers,
  })
}
